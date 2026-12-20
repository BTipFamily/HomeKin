-- Disputes that arrive out of order.
--
-- Stripe does not promise the order of its events. Testing found two ways a
-- dispute could be lost, leaving a payment "succeeded" after the bank had taken
-- the money back:
--   1. A checkout event handled after the dispute moved the payment from
--      disputed back to succeeded. That move exists for a dispute that was won,
--      and only stripe_dispute() may make it now.
--   2. A dispute closed as lost did nothing unless the payment was already
--      marked disputed, so a missed "created" event hid the loss as well.
--
-- stripe_dispute() also reports the payment's status, and leaves a payment that
-- has not settled yet alone, so the app can bring the payment in and try again.
--
-- Run after 041. Both functions keep their signatures, so their grants stay.

-- ============================================================
-- 1. Checkout never overrules a dispute
-- ============================================================

create or replace function sync_stripe_payment(
  p_payment uuid,
  p_to text,
  p_payment_intent text default null,
  p_method text default null,
  p_stripe_payment_method text default null,
  p_fee_cents bigint default null,
  p_reason text default null,
  p_actor_type text default 'webhook'
)
returns boolean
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
  if v.method not in ('stripe_card', 'stripe_ach') then
    raise exception 'Not a Stripe payment' using errcode = 'check_violation';
  end if;

  update payments set
    stripe_payment_intent_id = coalesce(stripe_payment_intent_id, p_payment_intent),
    method = case when p_method in ('stripe_card', 'stripe_ach') then p_method else method end,
    stripe_payment_method = coalesce(p_stripe_payment_method, stripe_payment_method),
    stripe_fee_cents = coalesce(p_fee_cents, stripe_fee_cents)
  where id = p_payment;

  -- A checkout stays "paid" at Stripe for as long as the dispute runs. Only the
  -- dispute closing may put the payment back.
  if v.status = 'disputed' and p_to = 'succeeded' then
    return false;
  end if;

  return apply_payment_status(p_payment, p_to, null, p_actor_type, p_reason,
    jsonb_strip_nulls(jsonb_build_object('payment_intent', p_payment_intent)));
end $$;

-- ============================================================
-- 2. Disputes
-- ============================================================

/**
 * A Stripe dispute on one of our payments.
 *
 * p_event: 'created' or 'closed'. p_status: Stripe's dispute status.
 * Returns {payment_id, family_id, reunion_id, status, changed}, or null when
 * the payment intent is not one of ours. status is the payment's afterwards:
 * pending or processing means the payment has not settled here yet, and nothing
 * was recorded. Idempotent: a replayed event changes nothing and reports
 * changed = false.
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

  if v.status in ('pending', 'processing') then
    null;

  elsif p_event = 'created' then
    v_changed := apply_payment_status(v.id, 'disputed', null, 'webhook', 'Disputed with the bank',
      jsonb_build_object('dispute_id', p_dispute_id, 'dispute_status', p_status));

  elsif p_status = 'lost' and v.status in ('disputed', 'succeeded', 'partially_refunded') then
    -- The bank took back whatever the payment still held. It comes off the
    -- charges like any refund, so the balances show it as owed again. True
    -- whether or not we ever heard the dispute open.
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

  elsif v.status = 'disputed' and p_status in ('won', 'warning_closed', 'prevented') then
    select coalesce(sum(amount_cents), 0) into v_refunded
    from refunds where payment_id = v.id and status = 'succeeded';
    v_changed := apply_payment_status(v.id,
      case when v_refunded > 0 then 'partially_refunded' else 'succeeded' end,
      null, 'webhook', 'Dispute closed in our favour',
      jsonb_build_object('dispute_id', p_dispute_id, 'dispute_status', p_status));
  end if;
  -- Stripe sends no other status on close; anything else changes nothing.

  return jsonb_build_object(
    'payment_id', v.id,
    'family_id', v.family_id,
    'reunion_id', v.reunion_id,
    'status', (select status from payments where id = v.id),
    'changed', v_changed);
end $$;
