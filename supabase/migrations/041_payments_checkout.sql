-- Payments, phase P-B: what Stripe Checkout and its webhook need beyond 040.
--
-- Payment tables only. Three changes:
--   1. A Checkout Session can only be attached to a payment that is still
--      pending, so a session opened after its reservation was written off can
--      never take money the ledger would then refuse.
--   2. disputed -> partially_refunded joins the state machine: a dispute won
--      on a payment that had already been partly refunded goes back to where
--      it was, not to "succeeded".
--   3. stripe_dispute(): Stripe's disputes, applied. Opened -> disputed. Won
--      (or an inquiry closed, or a chargeback prevented) -> back to succeeded
--      or partially_refunded. Lost -> whatever the payment still held comes
--      off its charges as a refund, and the payment ends refunded.

-- ============================================================
-- 1. Attach only to a pending payment
-- ============================================================

create or replace function attach_checkout_session(p_payment uuid, p_session_id text)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v payments%rowtype;
begin
  select * into v from payments where id = p_payment for update;
  if v.id is null then
    raise exception 'Payment not found' using errcode = 'no_data_found';
  end if;
  if v.stripe_checkout_session_id = p_session_id then
    return;  -- the same session again: a retry, or the webhook racing the route
  end if;
  if v.stripe_checkout_session_id is not null then
    raise exception 'Payment already has a different checkout session' using errcode = 'check_violation';
  end if;
  if v.status <> 'pending' then
    raise exception 'Payment is % and can no longer take a checkout session', v.status
      using errcode = 'check_violation';
  end if;
  update payments set stripe_checkout_session_id = p_session_id where id = p_payment;
end $$;

-- ============================================================
-- 2. A won dispute can return to partially refunded
-- ============================================================

create or replace function payment_transition_allowed(p_from text, p_to text)
returns boolean
language sql
immutable
as $$
  select (p_from, p_to) in (
    ('pending', 'processing'), ('pending', 'succeeded'), ('pending', 'failed'), ('pending', 'canceled'),
    ('processing', 'succeeded'), ('processing', 'failed'),
    ('succeeded', 'partially_refunded'), ('succeeded', 'refunded'), ('succeeded', 'disputed'),
    ('partially_refunded', 'refunded'), ('partially_refunded', 'disputed'),
    ('disputed', 'succeeded'), ('disputed', 'partially_refunded'), ('disputed', 'refunded'),
    ('pending_confirmation', 'succeeded'), ('pending_confirmation', 'rejected')
  )
$$;

-- ============================================================
-- 3. Disputes
-- ============================================================

/**
 * A Stripe dispute on one of our payments.
 *
 * p_event: 'created' or 'closed'. p_status: Stripe's dispute status.
 * Returns {payment_id, family_id, reunion_id, changed}, or null when the
 * payment intent is not one of ours. Idempotent: a replayed event changes
 * nothing and reports changed = false.
 */
create or replace function stripe_dispute(
  p_payment_intent text,
  p_dispute_id text,
  p_event text,
  p_status text
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v payments%rowtype;
  v_changed boolean := false;
  v_refunded bigint;
  v_left bigint;
  v_refund refunds%rowtype;
begin
  if p_event not in ('created', 'closed') then
    raise exception 'Unknown dispute event %', p_event using errcode = 'invalid_parameter_value';
  end if;

  select * into v from payments where stripe_payment_intent_id = p_payment_intent for update;
  if v.id is null then
    return null;
  end if;

  if p_event = 'created' then
    v_changed := apply_payment_status(v.id, 'disputed', null, 'webhook', 'Disputed with the bank',
      jsonb_build_object('dispute_id', p_dispute_id, 'dispute_status', p_status));

  elsif v.status = 'disputed' then
    if p_status = 'lost' then
      -- The bank took back whatever the payment still held. It comes off the
      -- charges like any refund, so the balances show it as owed again.
      v_left := payment_refundable_cents(v.id);
      if v_left > 0 then
        insert into refunds (payment_id, amount_cents, reason, status)
        values (v.id, v_left, 'Dispute lost (' || p_dispute_id || ')', 'pending')
        returning * into v_refund;
        perform payment_audit(v.family_id, null, 'webhook', 'refund', v_refund.id,
          'dispute_lost', null, 'pending', v_left,
          jsonb_build_object('payment_id', v.id, 'dispute_id', p_dispute_id));
        v_changed := settle_refund(v_refund.id, 'succeeded', 'webhook');
      else
        v_changed := apply_payment_status(v.id, 'refunded', null, 'webhook', 'Dispute lost',
          jsonb_build_object('dispute_id', p_dispute_id));
      end if;
    elsif p_status in ('won', 'warning_closed', 'prevented') then
      select coalesce(sum(amount_cents), 0) into v_refunded
      from refunds where payment_id = v.id and status = 'succeeded';
      v_changed := apply_payment_status(v.id,
        case when v_refunded > 0 then 'partially_refunded' else 'succeeded' end,
        null, 'webhook', 'Dispute closed in our favour',
        jsonb_build_object('dispute_id', p_dispute_id, 'dispute_status', p_status));
    end if;
    -- Stripe sends no other status on close; anything else changes nothing.
  end if;

  return jsonb_build_object(
    'payment_id', v.id,
    'family_id', v.family_id,
    'reunion_id', v.reunion_id,
    'changed', v_changed);
end $$;

do $$
declare
  v_fn regprocedure;
begin
  foreach v_fn in array array[
    'attach_checkout_session(uuid,text)',
    'stripe_dispute(text,text,text,text)'
  ]::regprocedure[] loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;
