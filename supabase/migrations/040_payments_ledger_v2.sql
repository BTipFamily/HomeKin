-- ============================================================
-- Payments ledger v2: charges, payments, allocations, refunds, audit
-- ============================================================
--
-- 015 gave money a ledger, but "what is owed" stayed a mutable number on
-- `balances`, rewritten whenever a signup or a price changed, and a payment
-- could only ever pay one balance. That shape cannot express a checkout that
-- settles several events at once, a card payment still in flight, a refund tied
-- to the payment it returns, or a record of who moved what.
--
-- The new shape, all money in integer cents:
--
--   charges              what a member owes, one row per signup (or a general
--                        fund / adjustment line). The price is a snapshot taken
--                        at signup: editing an event's cost reprices nobody.
--                        Group-rate events are the one deliberate exception:
--                        their price is a rule about the whole event ("cheaper
--                        once 30 come"), so reprice_group_event re-applies the
--                        rule, up or down, and audits every change.
--   payments             one row per attempt to pay. Status only moves forward
--                        (assert_payment_transition), so a late or replayed
--                        webhook cannot undo anything.
--   payment_allocations  how a payment's money is spread over charges. A refund
--                        is a set of negative rows pointing at its refund.
--   refunds              money going back, through Stripe or by hand.
--   payment_audit_log    append-only record of every money action.
--
-- Nothing signed in writes these tables. Every write is one of the functions in
-- section 8, called by server code under the service role with the acting
-- member passed in and re-checked here.
--
-- Treasurer is a new role between committee and admin. Committee keeps all it
-- could do before except moving money; treasurer and admin confirm, record and
-- refund.
--
-- Existing data is converted in place (section 9). The migration refuses to
-- finish if any member's owed or paid total for a reunion comes out different.
--
-- SHIP TOGETHER WITH ITS APP CODE. `balances` and the old `payments` are gone
-- afterwards; the app from before this migration cannot run against it.

-- ============================================================
-- 0. Move the old tables out of the way
-- ============================================================

alter table balances rename to balances_legacy;
alter table payments rename to payments_legacy;

-- Their index (and so constraint) names would collide with the new tables'.
do $$
declare
  v_index regclass;
begin
  for v_index in
    select indexrelid::regclass from pg_index
    where indrelid in ('balances_legacy'::regclass, 'payments_legacy'::regclass)
  loop
    execute format('alter index %s rename to %I', v_index, 'legacy_' || v_index::text);
  end loop;
end $$;

-- ============================================================
-- 1. The treasurer role
-- ============================================================

alter table members drop constraint members_role_check;
alter table members add constraint members_role_check
  check (role in ('member', 'committee', 'treasurer', 'admin'));

/** Committee, treasurer or admin: can see the family's money and run events. */
create or replace function is_committee_role(p_role text)
returns boolean
language sql
immutable
as $$ select coalesce(p_role in ('committee', 'treasurer', 'admin'), false) $$;

/** Treasurer or admin: can move money. */
create or replace function is_money_role(p_role text)
returns boolean
language sql
immutable
as $$ select coalesce(p_role in ('treasurer', 'admin'), false) $$;

-- ============================================================
-- 2. Tables
-- ============================================================

create table charges (
  id uuid primary key default uuid_generate_v4(),
  family_id uuid not null references families(id) on delete cascade,
  reunion_id uuid not null references reunions(id) on delete cascade,
  -- Cascades as balances did: deleting a member, or a member deleting their own
  -- account, takes their money rows with it (an account that cannot be closed
  -- until it is paid up is not allowed). The audit log has no foreign keys and
  -- keeps the record.
  payer_member_id uuid not null references members(id) on delete cascade,
  kind text not null check (kind in ('event', 'general_fund', 'adjustment')),
  -- Set null, never cascade: cancelling a signup or deleting an event must not
  -- take a paid charge, and the record of real money, with it. The signup
  -- triggers void the charge before the link is cleared.
  signup_id uuid unique references signups(id) on delete set null,
  sub_event_id uuid references sub_events(id) on delete set null,
  description text not null,
  quantity integer not null check (quantity > 0),
  unit_amount_cents bigint not null check (unit_amount_cents >= 0),
  amount_cents bigint generated always as (quantity * unit_amount_cents) stored,
  status text not null default 'active' check (status in ('active', 'void')),
  voided_by uuid references members(id) on delete set null,
  void_reason text,
  voided_at timestamptz,
  created_by uuid references members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table payments (
  id uuid primary key default uuid_generate_v4(),
  family_id uuid not null references families(id) on delete cascade,
  reunion_id uuid not null references reunions(id) on delete cascade,
  payer_member_id uuid not null references members(id) on delete cascade,
  method text not null check (method in (
    'stripe_card', 'stripe_ach', 'zelle', 'cashapp', 'check', 'cash', 'other'
  )),
  amount_cents bigint not null check (amount_cents > 0),
  currency text not null default 'usd',
  status text not null check (status in (
    'pending',               -- stripe session created, not completed
    'processing',            -- stripe completed, funds not settled (bank debit)
    'succeeded',
    'failed',
    'canceled',              -- session expired or abandoned
    'pending_confirmation',  -- manual payment awaiting a treasurer
    'rejected',              -- manual payment rejected by a treasurer
    'refunded',
    'partially_refunded',
    'disputed'
  )),
  -- Why it failed, was rejected or was canceled, in words for the treasurer.
  status_reason text,
  stripe_checkout_session_id text unique,
  -- Fixed when the row is made, so a retried checkout call sends Stripe the
  -- same parameters and its idempotency key hands back the same session.
  stripe_session_expires_at timestamptz,
  stripe_payment_intent_id text unique,
  -- apple_pay, google_pay, link, card, us_bank_account... Unconstrained on
  -- purpose; see 018.
  stripe_payment_method text,
  stripe_fee_cents bigint check (stripe_fee_cents is null or stripe_fee_cents >= 0),
  manual_reference text,
  note text,
  -- When the money arrived: set on success, or given for a manual payment.
  paid_at timestamptz,
  confirmed_by uuid references members(id) on delete set null,
  confirmed_at timestamptz,
  -- Nullable, unlike the spec: who recorded a payment must not be able to take
  -- it with them. Deleting a treasurer's profile would otherwise cascade away
  -- every payment they ever recorded for somebody else.
  created_by uuid references members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint no_self_confirm check (confirmed_by is null or confirmed_by <> payer_member_id)
);

create table refunds (
  id uuid primary key default uuid_generate_v4(),
  family_id uuid not null references families(id) on delete cascade,
  payment_id uuid not null references payments(id) on delete cascade,
  amount_cents bigint not null check (amount_cents > 0),
  reason text not null,
  status text not null check (status in ('pending', 'succeeded', 'failed', 'canceled')),
  stripe_refund_id text unique,
  -- Null when the refund was made in the Stripe dashboard and HomeKin only
  -- heard about it from the webhook.
  requested_by uuid references members(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table payment_allocations (
  id uuid primary key default uuid_generate_v4(),
  family_id uuid not null references families(id) on delete cascade,
  payment_id uuid not null references payments(id) on delete cascade,
  charge_id uuid not null references charges(id) on delete cascade,
  refund_id uuid references refunds(id) on delete cascade,
  amount_cents bigint not null,
  created_at timestamptz not null default now(),
  constraint sign_matches_type check (
    (refund_id is null and amount_cents > 0) or (refund_id is not null and amount_cents < 0)
  )
);

create table payment_audit_log (
  id bigserial primary key,
  family_id uuid not null references families(id) on delete cascade,
  actor_member_id uuid,
  actor_type text not null check (actor_type in ('member', 'treasurer', 'admin', 'webhook', 'cron', 'system')),
  entity_type text not null,
  entity_id uuid,
  action text not null,
  from_status text,
  to_status text,
  amount_cents bigint,
  details jsonb,
  created_at timestamptz not null default now()
);

create index charges_family_idx on charges (family_id);
create index charges_reunion_idx on charges (reunion_id);
create index charges_payer_idx on charges (payer_member_id);
create index charges_sub_event_idx on charges (sub_event_id);
create index charges_voided_by_idx on charges (voided_by);
create index charges_created_by_idx on charges (created_by);

create index payments_family_idx on payments (family_id);
create index payments_reunion_idx on payments (reunion_id);
create index payments_payer_idx on payments (payer_member_id);
create index payments_confirmed_by_idx on payments (confirmed_by);
create index payments_created_by_idx on payments (created_by);
create index payments_status_updated_idx on payments (status, updated_at);

create index refunds_family_idx on refunds (family_id);
create index refunds_payment_idx on refunds (payment_id);
create index refunds_requested_by_idx on refunds (requested_by);

create index payment_allocations_family_idx on payment_allocations (family_id);
create index payment_allocations_payment_idx on payment_allocations (payment_id);
create index payment_allocations_charge_idx on payment_allocations (charge_id);
create index payment_allocations_refund_idx on payment_allocations (refund_id);

create index payment_audit_log_family_idx on payment_audit_log (family_id, created_at desc);
create index payment_audit_log_entity_idx on payment_audit_log (entity_id);

create trigger charges_updated_at before update on charges
  for each row execute function handle_updated_at();
create trigger payments_updated_at before update on payments
  for each row execute function handle_updated_at();
create trigger refunds_updated_at before update on refunds
  for each row execute function handle_updated_at();

-- Every parent named, so a charge cannot join one family's reunion to another
-- family's member (set_family_id, as revised in 038, checks they agree).
create trigger charges_family before insert or update on charges
  for each row execute function set_family_id('reunions', 'reunion_id', 'members', 'payer_member_id');
create trigger payments_family before insert or update on payments
  for each row execute function set_family_id('reunions', 'reunion_id', 'members', 'payer_member_id');
create trigger refunds_family before insert or update on refunds
  for each row execute function set_family_id('payments', 'payment_id');
create trigger payment_allocations_family before insert or update on payment_allocations
  for each row execute function set_family_id('payments', 'payment_id', 'charges', 'charge_id');

-- ============================================================
-- 3. Invariants the database holds, whoever writes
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
    ('disputed', 'succeeded'), ('disputed', 'refunded'),
    ('pending_confirmation', 'succeeded'), ('pending_confirmation', 'rejected')
  )
$$;

/** Raises on any status change the state machine does not allow. */
create or replace function assert_payment_transition(p_from text, p_to text)
returns void
language plpgsql
immutable
as $$
begin
  if p_from is distinct from p_to and not payment_transition_allowed(p_from, p_to) then
    raise exception 'A payment cannot move from % to %', p_from, p_to
      using errcode = 'check_violation';
  end if;
end $$;

create or replace function payments_guard_update()
returns trigger
language plpgsql
as $$
begin
  perform assert_payment_transition(old.status, new.status);
  if new.amount_cents <> old.amount_cents then
    raise exception 'A payment''s amount cannot change once recorded'
      using errcode = 'check_violation';
  end if;
  -- merge_members moves a duplicate profile's payments to the kept profile, and
  -- says so for the length of its transaction.
  if new.payer_member_id <> old.payer_member_id
     and current_setting('homekin.merging', true) is distinct from 'on' then
    raise exception 'A payment''s payer cannot change'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger payments_guard before update on payments
  for each row execute function payments_guard_update();

/** An allocation joins a payment and a charge of the same payer and reunion. */
create or replace function payment_allocations_guard()
returns trigger
language plpgsql
as $$
declare
  v_payment payments%rowtype;
  v_charge charges%rowtype;
begin
  select * into v_payment from payments where id = new.payment_id;
  select * into v_charge from charges where id = new.charge_id;
  if v_payment.payer_member_id <> v_charge.payer_member_id
     or v_payment.reunion_id <> v_charge.reunion_id then
    raise exception 'A payment can only be applied to its own payer''s charges in the same reunion'
      using errcode = 'check_violation';
  end if;
  if new.refund_id is not null and not exists (
    select 1 from refunds r where r.id = new.refund_id and r.payment_id = new.payment_id
  ) then
    raise exception 'A refund allocation must belong to the refund''s own payment'
      using errcode = 'check_violation';
  end if;
  return new;
end $$;

create trigger payment_allocations_guard before insert or update on payment_allocations
  for each row execute function payment_allocations_guard();

/**
 * A payment's positive allocations add up to the payment. Checked at commit, so
 * a function can insert the payment and then its allocations.
 */
create or replace function payment_allocations_balance_check()
returns trigger
language plpgsql
as $$
declare
  v_payment uuid;
  v_amount bigint;
  v_allocated bigint;
begin
  if tg_table_name = 'payments' then
    v_payment := new.id;
  elsif tg_op = 'DELETE' then
    v_payment := old.payment_id;
  else
    v_payment := new.payment_id;
  end if;

  select amount_cents into v_amount from payments where id = v_payment;
  if v_amount is null then
    return null;  -- the payment itself is gone, by cascade; nothing to balance
  end if;
  select coalesce(sum(amount_cents), 0) into v_allocated
  from payment_allocations where payment_id = v_payment and refund_id is null;
  if v_allocated <> v_amount then
    raise exception 'Payment % is % cents but its allocations add up to % cents',
      v_payment, v_amount, v_allocated
      using errcode = 'check_violation';
  end if;
  return null;
end $$;

create constraint trigger payment_allocations_balance
  after insert or update or delete on payment_allocations
  deferrable initially deferred
  for each row execute function payment_allocations_balance_check();

create constraint trigger payments_allocations_balance
  after insert on payments
  deferrable initially deferred
  for each row execute function payment_allocations_balance_check();

-- ============================================================
-- 4. What is owed, paid and reserved
-- ============================================================

-- Allocations of these payments count as money received (refund rows included,
-- as negatives)...
create or replace function payment_status_counts_as_paid(p_status text)
returns boolean language sql immutable
as $$ select p_status in ('succeeded', 'partially_refunded', 'refunded', 'disputed') $$;

-- ...and of these, as money in flight that nobody else may claim.
create or replace function payment_status_reserves(p_status text)
returns boolean language sql immutable
as $$ select p_status in ('pending', 'processing', 'pending_confirmation') $$;

-- security_invoker: the views read through the caller's row-level security and
-- the family wall, so a member sees only their own charges.
create view charge_balances with (security_invoker = true) as
select
  c.id as charge_id,
  c.family_id,
  c.reunion_id,
  c.payer_member_id,
  c.kind,
  c.signup_id,
  c.sub_event_id,
  c.description,
  c.quantity,
  c.unit_amount_cents,
  c.amount_cents,
  c.status,
  c.void_reason,
  c.created_at,
  coalesce(a.paid_cents, 0)::bigint as paid_cents,
  coalesce(a.reserved_cents, 0)::bigint as reserved_cents,
  case when c.status = 'active'
    then greatest(c.amount_cents - coalesce(a.paid_cents, 0) - coalesce(a.reserved_cents, 0), 0)
    else 0
  end::bigint as payable_cents,
  greatest(coalesce(a.paid_cents, 0) - case when c.status = 'active' then c.amount_cents else 0 end, 0)::bigint
    as credit_cents
from charges c
left join (
  select
    pa.charge_id,
    sum(pa.amount_cents) filter (where payment_status_counts_as_paid(p.status)) as paid_cents,
    sum(pa.amount_cents) filter (where payment_status_reserves(p.status)) as reserved_cents
  from payment_allocations pa
  join payments p on p.id = pa.payment_id
  group by pa.charge_id
) a on a.charge_id = c.id;

create view member_reunion_balances with (security_invoker = true) as
select
  family_id,
  reunion_id,
  payer_member_id,
  sum(case when status = 'active' then amount_cents else 0 end)::bigint as owed_cents,
  sum(paid_cents)::bigint as paid_cents,
  sum(reserved_cents)::bigint as reserved_cents,
  greatest(
    sum(case when status = 'active' then amount_cents else 0 end) - sum(paid_cents) - sum(reserved_cents),
    0
  )::bigint as payable_cents,
  greatest(sum(paid_cents) - sum(case when status = 'active' then amount_cents else 0 end), 0)::bigint
    as credit_cents
from charge_balances
group by family_id, reunion_id, payer_member_id;

revoke all on charge_balances, member_reunion_balances from public, anon;
grant select on charge_balances, member_reunion_balances to authenticated, service_role;

-- ============================================================
-- 5. Row-level security
-- ============================================================

alter table charges enable row level security;
alter table payments enable row level security;
alter table refunds enable row level security;
alter table payment_allocations enable row level security;
alter table payment_audit_log enable row level security;

create policy "Charges: payer or committee can view" on charges
  for select to authenticated
  using (payer_member_id = get_my_member_id() or is_committee_role(get_my_role()));

create policy "Payments: payer or committee can view" on payments
  for select to authenticated
  using (payer_member_id = get_my_member_id() or is_committee_role(get_my_role()));

create policy "Refunds: payer or committee can view" on refunds
  for select to authenticated
  using (
    is_committee_role(get_my_role())
    or exists (select 1 from payments p where p.id = refunds.payment_id
               and p.payer_member_id = get_my_member_id())
  );

create policy "Allocations: payer or committee can view" on payment_allocations
  for select to authenticated
  using (
    is_committee_role(get_my_role())
    or exists (select 1 from payments p where p.id = payment_allocations.payment_id
               and p.payer_member_id = get_my_member_id())
  );

create policy "Payment audit: treasurer or admin can view" on payment_audit_log
  for select to authenticated
  using (is_money_role(get_my_role()));

do $$
declare
  v_table text;
begin
  foreach v_table in array array['charges', 'payments', 'refunds', 'payment_allocations', 'payment_audit_log'] loop
    execute format(
      'create policy %I on %I as restrictive for all to authenticated '
      'using (family_id = (select active_family_id())) '
      'with check (family_id = (select active_family_id()))',
      'Family wall: ' || v_table, v_table
    );
    -- No write policies exist, so RLS already refuses writes. The grants go too,
    -- so a permissive policy added later cannot quietly reopen them.
    execute format('revoke insert, update, delete, truncate on %I from public, anon, authenticated', v_table);
  end loop;
end $$;

-- Append-only for everybody, the service role included. Rows arrive only
-- through payment_audit(), which runs as the table's owner.
revoke insert, update, delete, truncate on payment_audit_log from service_role;
revoke all on sequence payment_audit_log_id_seq from public, anon, authenticated, service_role;

create or replace function payment_audit_log_immutable()
returns trigger
language plpgsql
as $$
begin
  raise exception 'The payment audit log cannot be changed' using errcode = 'insufficient_privilege';
end $$;

create trigger payment_audit_log_no_update before update on payment_audit_log
  for each row execute function payment_audit_log_immutable();

-- ============================================================
-- 6. Internal helpers
-- ============================================================

create or replace function payment_audit(
  p_family uuid,
  p_actor uuid,
  p_actor_type text,
  p_entity_type text,
  p_entity_id uuid,
  p_action text,
  p_from text default null,
  p_to text default null,
  p_amount bigint default null,
  p_details jsonb default null
)
returns void
language sql
security definer
set search_path = public
as $$
  insert into payment_audit_log
    (family_id, actor_member_id, actor_type, entity_type, entity_id, action,
     from_status, to_status, amount_cents, details)
  values
    (p_family, p_actor, p_actor_type, p_entity_type, p_entity_id, p_action,
     p_from, p_to, p_amount, p_details);
$$;

/** The acting member, checked to belong to the family the money belongs to. */
create or replace function money_actor(p_actor uuid, p_family uuid)
returns members
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v members%rowtype;
begin
  select * into v from members where id = p_actor;
  if v.id is null or v.family_id <> p_family then
    raise exception 'That member is not part of this family' using errcode = 'insufficient_privilege';
  end if;
  return v;
end $$;

create or replace function money_actor_type(p_role text)
returns text language sql immutable
as $$ select case when p_role in ('treasurer', 'admin') then p_role else 'member' end $$;

/** Payable cents on one charge right now. Call with the charge locked. */
create or replace function charge_payable_cents(p_charge uuid)
returns bigint
language sql
stable
as $$
  select case when c.status = 'active'
    then greatest(c.amount_cents - coalesce((
      select sum(pa.amount_cents) from payment_allocations pa
      join payments p on p.id = pa.payment_id
      where pa.charge_id = c.id
        and (payment_status_counts_as_paid(p.status) or payment_status_reserves(p.status))
    ), 0), 0)
    else 0 end
  from charges c where c.id = p_charge
$$;

/**
 * Moves a payment along the state machine and audits it. True when the status
 * changed. A move the machine refuses is logged and ignored rather than raised:
 * that is how a webhook arriving out of order does nothing.
 */
create or replace function apply_payment_status(
  p_payment uuid,
  p_to text,
  p_actor uuid,
  p_actor_type text,
  p_reason text default null,
  p_details jsonb default null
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

  if v.status = p_to then
    return false;
  end if;

  if not payment_transition_allowed(v.status, p_to) then
    perform payment_audit(v.family_id, p_actor, p_actor_type, 'payment', v.id,
      'transition_refused', v.status, p_to, v.amount_cents, p_details);
    return false;
  end if;

  update payments set
    status = p_to,
    status_reason = coalesce(p_reason, status_reason),
    paid_at = case when p_to = 'succeeded' and paid_at is null then now() else paid_at end
  where id = p_payment;

  perform payment_audit(v.family_id, p_actor, p_actor_type, 'payment', v.id,
    'status_changed', v.status, p_to, v.amount_cents,
    coalesce(p_details, '{}'::jsonb) || jsonb_strip_nulls(jsonb_build_object('reason', p_reason)));
  return true;
end $$;

-- ============================================================
-- 7. Charges follow signups
-- ============================================================

/** Per-person price of an event right now, in cents. Null: HomeKin bills nothing. */
create or replace function event_unit_price_cents(p_sub_event uuid)
returns bigint
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_event sub_events%rowtype;
  v_total integer;
  v_tier numeric;
begin
  select * into v_event from sub_events where id = p_sub_event;
  if v_event.id is null or v_event.booking_mode = 'direct' then
    return null;
  end if;

  if v_event.booking_mode = 'group' then
    select coalesce(sum(headcount), 0) into v_total from signups where sub_event_id = p_sub_event;
    select price_per_person into v_tier
    from event_price_tiers
    where sub_event_id = p_sub_event and min_headcount <= v_total
    order by min_headcount desc
    limit 1;
    -- Never above the base price, as effectivePricePerPerson in
    -- src/lib/event-pricing.ts also insists.
    return round(least(coalesce(v_tier, v_event.cost_per_person), v_event.cost_per_person) * 100)::bigint;
  end if;

  if v_event.cost_per_person > 0 then
    return round(v_event.cost_per_person * 100)::bigint;
  end if;
  return null;
end $$;

/**
 * Re-applies a group event's tier rule to every active charge on it: the one
 * place a charge's unit price changes after signup. Each change is audited.
 * Called by the signup triggers and by the app after the tiers are edited.
 */
create or replace function reprice_group_event(p_sub_event uuid)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event sub_events%rowtype;
  v_unit bigint;
  v_charge record;
  v_count integer := 0;
begin
  select * into v_event from sub_events where id = p_sub_event;
  if v_event.id is null or v_event.booking_mode <> 'group' then
    return 0;
  end if;
  v_unit := event_unit_price_cents(p_sub_event);

  for v_charge in
    select c.* from charges c
    where c.sub_event_id = p_sub_event and c.kind = 'event' and c.status = 'active'
      and c.unit_amount_cents <> v_unit
    order by c.id
    for update
  loop
    update charges set unit_amount_cents = v_unit where id = v_charge.id;
    perform payment_audit(v_charge.family_id, null, 'system', 'charge', v_charge.id,
      'group_repriced', null, null, v_charge.quantity * v_unit,
      jsonb_build_object('from_unit_cents', v_charge.unit_amount_cents, 'to_unit_cents', v_unit));
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;

/** Creates or updates a signup's event charge, at the event's current price. */
create or replace function signups_sync_charge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event sub_events%rowtype;
  v_unit bigint;
  v_charge charges%rowtype;
begin
  select * into v_event from sub_events where id = new.sub_event_id;
  v_unit := event_unit_price_cents(new.sub_event_id);
  select * into v_charge from charges where signup_id = new.id;

  if v_charge.id is null then
    if v_unit is not null then
      insert into charges (reunion_id, payer_member_id, kind, signup_id, sub_event_id,
                           description, quantity, unit_amount_cents)
      values (v_event.reunion_id, new.member_id, 'event', new.id, new.sub_event_id,
              v_event.name, new.headcount, v_unit)
      returning * into v_charge;
      perform payment_audit(v_charge.family_id, null, 'system', 'charge', v_charge.id,
        'charge_created', null, 'active', v_charge.amount_cents,
        jsonb_build_object('signup_id', new.id, 'quantity', new.headcount, 'unit_cents', v_unit));
    end if;
  elsif tg_op = 'UPDATE' and new.headcount <> old.headcount and v_charge.status = 'active' then
    update charges
    set quantity = new.headcount,
        unit_amount_cents = coalesce(v_unit, unit_amount_cents)
    where id = v_charge.id;
    perform payment_audit(v_charge.family_id, null, 'system', 'charge', v_charge.id,
      'charge_requantified', null, null, new.headcount * coalesce(v_unit, v_charge.unit_amount_cents),
      jsonb_build_object('from_quantity', old.headcount, 'to_quantity', new.headcount,
                         'unit_cents', coalesce(v_unit, v_charge.unit_amount_cents)));
  end if;

  if v_event.booking_mode = 'group' then
    perform reprice_group_event(new.sub_event_id);
  end if;
  return null;
end $$;

/**
 * Cancelling a signup voids its charge. The row stays, so money already paid
 * against it shows as a credit for the treasurer to refund or move. Runs
 * before the delete because the foreign key clears signup_id afterwards.
 */
create or replace function signups_void_charge()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_charge charges%rowtype;
  v_me uuid := get_my_member_id();
begin
  update charges
  set status = 'void',
      void_reason = 'Signup cancelled',
      voided_at = now(),
      voided_by = v_me
  where signup_id = old.id and status = 'active'
  returning * into v_charge;

  if v_charge.id is not null then
    perform payment_audit(v_charge.family_id, v_me,
      case when v_me is null then 'system' else 'member' end,
      'charge', v_charge.id, 'charge_voided', 'active', 'void', v_charge.amount_cents,
      jsonb_build_object('reason', 'Signup cancelled', 'signup_id', old.id));
  end if;
  return old;
end $$;

create or replace function signups_reprice_after_delete()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  perform reprice_group_event(old.sub_event_id);
  return null;
end $$;

-- ============================================================
-- 8. Money operations (service role only)
-- ============================================================

/**
 * Reserves the payable amount on a set of charges for one Stripe Checkout.
 *
 * Reuses a still-open pending payment for exactly the same charges, so a double
 * click or a second tab gets the same session rather than a second reservation.
 * A pending payment that never got a session within five minutes (the Stripe
 * call failed and nothing cleaned up) is failed first, releasing what it held.
 */
create or replace function create_stripe_payment(
  p_payer uuid,
  p_reunion uuid,
  p_charge_ids uuid[],
  p_max_cents bigint,
  p_method text default 'stripe_card'
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_ids uuid[] := array(select distinct x from unnest(p_charge_ids) x where x is not null order by 1);
  v_payer members%rowtype;
  v_reunion reunions%rowtype;
  v_locked integer;
  v_charge record;
  v_total bigint := 0;
  v_existing payments%rowtype;
  v_payment payments%rowtype;
  v_lines jsonb := '[]'::jsonb;
  v_payable bigint;
begin
  if p_method not in ('stripe_card', 'stripe_ach') then
    raise exception 'Not a Stripe method' using errcode = 'invalid_parameter_value';
  end if;
  if coalesce(array_length(v_ids, 1), 0) = 0 then
    raise exception 'Choose at least one thing to pay for' using errcode = 'invalid_parameter_value';
  end if;

  select * into v_payer from members where id = p_payer;
  select * into v_reunion from reunions where id = p_reunion;
  if v_payer.id is null or v_reunion.id is null or v_payer.family_id <> v_reunion.family_id then
    raise exception 'Not found' using errcode = 'no_data_found';
  end if;

  -- In id order, so two overlapping checkouts cannot deadlock.
  perform 1 from charges where id = any(v_ids) order by id for update;
  get diagnostics v_locked = row_count;
  if v_locked <> array_length(v_ids, 1) then
    raise exception 'Some of those charges do not exist' using errcode = 'no_data_found';
  end if;
  if exists (
    select 1 from charges where id = any(v_ids)
      and (payer_member_id <> p_payer or reunion_id <> p_reunion or status <> 'active')
  ) then
    raise exception 'Those charges are not yours to pay' using errcode = 'insufficient_privilege';
  end if;

  -- Reservations whose Stripe call never came back.
  for v_existing in
    select p.* from payments p
    where p.payer_member_id = p_payer and p.status = 'pending'
      and p.stripe_checkout_session_id is null and p.created_at < now() - interval '5 minutes'
  loop
    perform apply_payment_status(v_existing.id, 'failed', null, 'system', 'Checkout was never opened');
  end loop;

  -- Same charges, still open: the same payment again.
  select p.* into v_existing
  from payments p
  where p.payer_member_id = p_payer and p.reunion_id = p_reunion and p.status = 'pending'
    and p.method = p_method
    and p.stripe_session_expires_at > now() + interval '2 minutes'
    and array(select pa.charge_id from payment_allocations pa
              where pa.payment_id = p.id order by 1) = v_ids
  order by p.created_at desc
  limit 1;

  if v_existing.id is not null then
    select coalesce(jsonb_agg(jsonb_build_object(
      'charge_id', c.id, 'description', c.description, 'quantity', c.quantity,
      'unit_amount_cents', c.unit_amount_cents, 'amount_cents', pa.amount_cents)
      order by c.created_at, c.id), '[]'::jsonb)
    into v_lines
    from payment_allocations pa join charges c on c.id = pa.charge_id
    where pa.payment_id = v_existing.id;

    return jsonb_build_object(
      'payment_id', v_existing.id,
      'amount_cents', v_existing.amount_cents,
      'session_id', v_existing.stripe_checkout_session_id,
      'expires_at', extract(epoch from v_existing.stripe_session_expires_at)::bigint,
      'reused', true,
      'lines', v_lines);
  end if;

  for v_charge in select * from charges where id = any(v_ids) order by created_at, id loop
    v_payable := charge_payable_cents(v_charge.id);
    if v_payable <= 0 then
      raise exception '% is already paid or being paid', v_charge.description
        using errcode = 'check_violation';
    end if;
    v_total := v_total + v_payable;
    v_lines := v_lines || jsonb_build_object(
      'charge_id', v_charge.id, 'description', v_charge.description,
      'quantity', v_charge.quantity, 'unit_amount_cents', v_charge.unit_amount_cents,
      'amount_cents', v_payable);
  end loop;

  if v_total < 50 then
    raise exception 'Card payments must be at least $0.50' using errcode = 'check_violation';
  end if;
  if v_total > p_max_cents then
    raise exception 'That is more than can be paid in one go ($%). Pay for fewer things at once.',
      to_char(p_max_cents / 100.0, 'FM999999990.00') using errcode = 'check_violation';
  end if;

  -- Stripe wants a session's expires_at at least 30 minutes after the session
  -- is created, and the session is created a moment after this row (or, if
  -- that call failed, on a retry within the five minutes before this row is
  -- written off as stale). Forty leaves room for both.
  insert into payments (reunion_id, payer_member_id, method, amount_cents, status,
                        stripe_session_expires_at, created_by)
  values (p_reunion, p_payer, p_method, v_total, 'pending',
          date_trunc('second', now() + interval '40 minutes'), p_payer)
  returning * into v_payment;

  insert into payment_allocations (payment_id, charge_id, amount_cents)
  select v_payment.id, (l ->> 'charge_id')::uuid, (l ->> 'amount_cents')::bigint
  from jsonb_array_elements(v_lines) l;

  perform payment_audit(v_payment.family_id, p_payer, 'member', 'payment', v_payment.id,
    'checkout_started', null, 'pending', v_total, jsonb_build_object('charge_ids', to_jsonb(v_ids)));

  return jsonb_build_object(
    'payment_id', v_payment.id,
    'amount_cents', v_total,
    'session_id', null,
    'expires_at', extract(epoch from v_payment.stripe_session_expires_at)::bigint,
    'reused', false,
    'lines', v_lines);
end $$;

/** Records the Checkout Session made for a pending payment. */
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
  if v.stripe_checkout_session_id is not null and v.stripe_checkout_session_id <> p_session_id then
    raise exception 'Payment already has a different checkout session' using errcode = 'check_violation';
  end if;
  update payments set stripe_checkout_session_id = p_session_id where id = p_payment;
end $$;

/**
 * Stripe's view of a payment, applied: the target status plus whatever Stripe
 * knows now (intent, wallet, fee, card or bank). Idempotent.
 */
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

  return apply_payment_status(p_payment, p_to, null, p_actor_type, p_reason,
    jsonb_strip_nulls(jsonb_build_object('payment_intent', p_payment_intent)));
end $$;

/**
 * A manual payment: a member reporting money sent outside Stripe, or a
 * treasurer recording one. The amount is spread over the charges in the order
 * given, never more than each one's payable amount.
 *
 * Reported by the payer: waits for a treasurer. Recorded by a treasurer or admin
 * for somebody else: confirmed at once, by them. A treasurer's own payment
 * still waits for someone else.
 */
create or replace function create_manual_payment(
  p_actor uuid,
  p_payer uuid,
  p_reunion uuid,
  p_charge_ids uuid[],
  p_amount_cents bigint,
  p_method text,
  p_reference text default null,
  p_note text default null,
  p_paid_at timestamptz default null
)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reunion reunions%rowtype;
  v_actor members%rowtype;
  v_remaining bigint := p_amount_cents;
  v_payable bigint;
  v_take bigint;
  v_charge record;
  v_payment payments%rowtype;
  v_auto boolean;
  v_lines jsonb := '[]'::jsonb;
  v_locked integer;
  v_distinct integer;
begin
  if p_method not in ('zelle', 'cashapp', 'check', 'cash', 'other') then
    raise exception 'Pick how the payment was made' using errcode = 'invalid_parameter_value';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'The amount must be more than zero' using errcode = 'invalid_parameter_value';
  end if;

  select * into v_reunion from reunions where id = p_reunion;
  if v_reunion.id is null then
    raise exception 'Reunion not found' using errcode = 'no_data_found';
  end if;
  v_actor := money_actor(p_actor, v_reunion.family_id);
  perform money_actor(p_payer, v_reunion.family_id);

  if p_actor <> p_payer and not is_money_role(v_actor.role) then
    raise exception 'Only a treasurer or admin can record a payment for someone else'
      using errcode = 'insufficient_privilege';
  end if;
  v_auto := p_actor <> p_payer;

  select count(distinct x) into v_distinct from unnest(p_charge_ids) x;
  perform 1 from charges where id = any(p_charge_ids) order by id for update;
  get diagnostics v_locked = row_count;
  if v_locked = 0 or v_locked <> v_distinct then
    raise exception 'Some of those charges do not exist' using errcode = 'no_data_found';
  end if;
  if exists (
    select 1 from charges where id = any(p_charge_ids)
      and (payer_member_id <> p_payer or reunion_id <> p_reunion or status <> 'active')
  ) then
    raise exception 'Those charges do not belong to that person' using errcode = 'insufficient_privilege';
  end if;

  for v_charge in
    select c.id from unnest(p_charge_ids) with ordinality as u(id, ord)
    join charges c on c.id = u.id order by u.ord
  loop
    exit when v_remaining = 0;
    v_payable := charge_payable_cents(v_charge.id);
    v_take := least(v_payable, v_remaining);
    if v_take > 0 and not (v_lines @> jsonb_build_array(jsonb_build_object('charge_id', v_charge.id))) then
      v_lines := v_lines || jsonb_build_object('charge_id', v_charge.id, 'amount_cents', v_take);
      v_remaining := v_remaining - v_take;
    end if;
  end loop;

  if v_remaining > 0 then
    raise exception 'That is $% more than is owed on what was picked',
      to_char(v_remaining / 100.0, 'FM999999990.00') using errcode = 'check_violation';
  end if;

  insert into payments (reunion_id, payer_member_id, method, amount_cents, status,
                        manual_reference, note, paid_at, confirmed_by, confirmed_at, created_by)
  values (p_reunion, p_payer, p_method, p_amount_cents,
          case when v_auto then 'succeeded' else 'pending_confirmation' end,
          nullif(trim(p_reference), ''), nullif(trim(p_note), ''),
          coalesce(p_paid_at, now()),
          case when v_auto then p_actor end,
          case when v_auto then now() end,
          p_actor)
  returning * into v_payment;

  insert into payment_allocations (payment_id, charge_id, amount_cents)
  select v_payment.id, (l ->> 'charge_id')::uuid, (l ->> 'amount_cents')::bigint
  from jsonb_array_elements(v_lines) l;

  perform payment_audit(v_payment.family_id, p_actor, money_actor_type(v_actor.role), 'payment',
    v_payment.id, case when v_auto then 'manual_recorded' else 'manual_reported' end,
    null, v_payment.status, p_amount_cents,
    jsonb_strip_nulls(jsonb_build_object('method', p_method, 'reference', p_reference,
                                         'payer', p_payer, 'allocations', v_lines)));
  return v_payment.id;
end $$;

/** A treasurer or admin agreeing that a reported payment arrived. */
create or replace function confirm_manual_payment(p_actor uuid, p_payment uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v payments%rowtype;
  v_actor members%rowtype;
begin
  select * into v from payments where id = p_payment for update;
  if v.id is null then
    raise exception 'Payment not found' using errcode = 'no_data_found';
  end if;
  v_actor := money_actor(p_actor, v.family_id);
  if not is_money_role(v_actor.role) then
    raise exception 'Only a treasurer or admin can confirm payments' using errcode = 'insufficient_privilege';
  end if;
  if v.status = 'succeeded' then
    return false;
  end if;
  if v.status <> 'pending_confirmation' then
    raise exception 'That payment is not waiting for confirmation' using errcode = 'check_violation';
  end if;
  if p_actor = v.payer_member_id then
    raise exception 'Someone else has to confirm your own payment' using errcode = 'insufficient_privilege';
  end if;

  update payments set confirmed_by = p_actor, confirmed_at = now() where id = p_payment;
  perform apply_payment_status(p_payment, 'succeeded', p_actor, money_actor_type(v_actor.role));
  return true;
end $$;

/** A treasurer or admin saying a reported payment never arrived. */
create or replace function reject_manual_payment(p_actor uuid, p_payment uuid, p_reason text)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v payments%rowtype;
  v_actor members%rowtype;
begin
  select * into v from payments where id = p_payment for update;
  if v.id is null then
    raise exception 'Payment not found' using errcode = 'no_data_found';
  end if;
  v_actor := money_actor(p_actor, v.family_id);
  if not is_money_role(v_actor.role) then
    raise exception 'Only a treasurer or admin can reject payments' using errcode = 'insufficient_privilege';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Say why it is being rejected' using errcode = 'invalid_parameter_value';
  end if;
  if v.status = 'rejected' then
    return false;
  end if;
  if v.status <> 'pending_confirmation' then
    raise exception 'Only a payment waiting for confirmation can be rejected' using errcode = 'check_violation';
  end if;
  return apply_payment_status(p_payment, 'rejected', p_actor, money_actor_type(v_actor.role), trim(p_reason));
end $$;

/** Cents of a payment not yet refunded or being refunded. */
create or replace function payment_refundable_cents(p_payment uuid)
returns bigint
language sql
stable
as $$
  select p.amount_cents - coalesce((
    select sum(r.amount_cents) from refunds r
    where r.payment_id = p.id and r.status in ('pending', 'succeeded')
  ), 0)
  from payments p where p.id = p_payment
$$;

/**
 * A refund finishing. On success the money comes off the charges the payment
 * was spread over, in proportion to what each still holds, and the payment
 * becomes refunded or partially refunded. Idempotent.
 */
create or replace function settle_refund(p_refund uuid, p_status text, p_actor_type text default 'webhook')
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_refund refunds%rowtype;
  v_payment payments%rowtype;
  v_left bigint;
  v_net_total bigint;
  v_line record;
  v_take bigint;
  v_refunded bigint;
  v_count integer;
  i integer := 0;
begin
  if p_status not in ('succeeded', 'failed', 'canceled', 'pending') then
    raise exception 'Unknown refund status %', p_status using errcode = 'invalid_parameter_value';
  end if;
  select * into v_refund from refunds where id = p_refund for update;
  if v_refund.id is null then
    raise exception 'Refund not found' using errcode = 'no_data_found';
  end if;
  select * into v_payment from payments where id = v_refund.payment_id for update;

  if v_refund.status = p_status or v_refund.status in ('succeeded', 'failed', 'canceled') then
    return false;  -- no change, or already final
  end if;

  update refunds set status = p_status where id = p_refund;
  perform payment_audit(v_refund.family_id, null, p_actor_type, 'refund', v_refund.id,
    'refund_status', v_refund.status, p_status, v_refund.amount_cents, null);

  if p_status <> 'succeeded' then
    return true;
  end if;

  v_left := v_refund.amount_cents;
  select coalesce(sum(net), 0), count(*) into v_net_total, v_count from (
    select sum(amount_cents) as net from payment_allocations
    where payment_id = v_payment.id group by charge_id having sum(amount_cents) > 0
  ) s;
  if v_net_total < v_refund.amount_cents then
    raise exception 'Refund is larger than what the payment still holds' using errcode = 'check_violation';
  end if;

  for v_line in
    select charge_id, sum(amount_cents) as net from payment_allocations
    where payment_id = v_payment.id
    group by charge_id having sum(amount_cents) > 0
    order by sum(amount_cents) desc, charge_id
  loop
    i := i + 1;
    v_take := case when i = v_count then v_left
                   else floor(v_refund.amount_cents::numeric * v_line.net / v_net_total)::bigint end;
    v_take := least(v_take, v_line.net, v_left);
    if v_take > 0 then
      insert into payment_allocations (payment_id, charge_id, refund_id, amount_cents)
      values (v_payment.id, v_line.charge_id, v_refund.id, -v_take);
      v_left := v_left - v_take;
    end if;
  end loop;

  if v_left > 0 then
    raise exception 'Could not place % cents of the refund', v_left using errcode = 'check_violation';
  end if;

  select coalesce(sum(amount_cents), 0) into v_refunded from refunds
  where payment_id = v_payment.id and status = 'succeeded';
  perform apply_payment_status(v_payment.id,
    case when v_refunded >= v_payment.amount_cents then 'refunded' else 'partially_refunded' end,
    null, p_actor_type);
  return true;
end $$;

/**
 * A treasurer or admin starting a refund. Manual payments are returned outside
 * HomeKin (Zelle back, cash back), so those settle at once; Stripe ones stay
 * pending until Stripe reports back.
 */
create or replace function create_refund(p_actor uuid, p_payment uuid, p_amount_cents bigint, p_reason text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v payments%rowtype;
  v_actor members%rowtype;
  v_refund refunds%rowtype;
  v_refundable bigint;
begin
  select * into v from payments where id = p_payment for update;
  if v.id is null then
    raise exception 'Payment not found' using errcode = 'no_data_found';
  end if;
  v_actor := money_actor(p_actor, v.family_id);
  if not is_money_role(v_actor.role) then
    raise exception 'Only a treasurer or admin can refund' using errcode = 'insufficient_privilege';
  end if;
  if v.status not in ('succeeded', 'partially_refunded') then
    raise exception 'Only a completed payment can be refunded' using errcode = 'check_violation';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'Say why the money is going back' using errcode = 'invalid_parameter_value';
  end if;
  v_refundable := payment_refundable_cents(p_payment);
  if p_amount_cents is null or p_amount_cents <= 0 or p_amount_cents > v_refundable then
    raise exception 'A refund can be at most $%', to_char(v_refundable / 100.0, 'FM999999990.00')
      using errcode = 'check_violation';
  end if;

  insert into refunds (payment_id, amount_cents, reason, status, requested_by)
  values (p_payment, p_amount_cents, trim(p_reason), 'pending', p_actor)
  returning * into v_refund;

  perform payment_audit(v.family_id, p_actor, money_actor_type(v_actor.role), 'refund', v_refund.id,
    'refund_requested', null, 'pending', p_amount_cents,
    jsonb_build_object('payment_id', p_payment, 'reason', trim(p_reason)));

  if v.method not in ('stripe_card', 'stripe_ach') then
    perform settle_refund(v_refund.id, 'succeeded', money_actor_type(v_actor.role));
  end if;
  return v_refund.id;
end $$;

create or replace function attach_stripe_refund(p_refund uuid, p_stripe_refund_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update refunds set stripe_refund_id = p_stripe_refund_id
  where id = p_refund and (stripe_refund_id is null or stripe_refund_id = p_stripe_refund_id);
$$;

/**
 * A Stripe refund as the webhook sees it, including ones made in the Stripe
 * dashboard that HomeKin never asked for. False when it is not one of ours.
 */
create or replace function sync_stripe_refund(
  p_payment_intent text,
  p_stripe_refund_id text,
  p_amount_cents bigint,
  p_status text,
  p_refund uuid default null
)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_payment payments%rowtype;
  v_refund refunds%rowtype;
  v_status text := case p_status
    when 'succeeded' then 'succeeded'
    when 'failed' then 'failed'
    when 'canceled' then 'canceled'
    else 'pending' end;
begin
  select * into v_payment from payments where stripe_payment_intent_id = p_payment_intent for update;
  if v_payment.id is null then
    return false;
  end if;

  select * into v_refund from refunds where stripe_refund_id = p_stripe_refund_id;
  if v_refund.id is null and p_refund is not null then
    select * into v_refund from refunds where id = p_refund and payment_id = v_payment.id;
    if v_refund.id is not null then
      perform attach_stripe_refund(v_refund.id, p_stripe_refund_id);
    end if;
  end if;

  if v_refund.id is null then
    insert into refunds (payment_id, amount_cents, reason, status, stripe_refund_id)
    values (v_payment.id, p_amount_cents, 'Refunded in Stripe', 'pending', p_stripe_refund_id)
    returning * into v_refund;
    perform payment_audit(v_payment.family_id, null, 'webhook', 'refund', v_refund.id,
      'refund_discovered', null, 'pending', p_amount_cents,
      jsonb_build_object('payment_id', v_payment.id));
  end if;

  if v_status = 'pending' then
    return true;
  end if;
  perform settle_refund(v_refund.id, v_status, 'webhook');
  return true;
end $$;

-- ============================================================
-- 9. Converting what exists
-- ============================================================
--
-- Old balance -> charge with the same id (skipped when nothing was ever owed
-- or paid on it). Old positive payment -> payment with the same id and one
-- allocation. Old negative payment -> a succeeded refund on the latest payment
-- on that balance with enough left, plus its negative allocation. Then every
-- member's owed and paid totals per reunion are compared, old against new.
--
-- One DO block, so it is one statement and the deferred allocation checks run
-- when it has finished rather than half way through.

do $$
declare
  r record;
  v_target uuid;
  v_refund uuid;
  v_bad integer;
  v_detail text;
begin
  if exists (select 1 from balances_legacy where amount_owed < 0) then
    raise exception 'A balance owes a negative amount; fix it before converting';
  end if;
  if exists (select 1 from payments_legacy where amount < 0 and status <> 'confirmed') then
    raise exception 'An unconfirmed refund exists; confirm or delete it before converting';
  end if;

  insert into charges (id, family_id, reunion_id, payer_member_id, kind, signup_id, sub_event_id,
                       description, quantity, unit_amount_cents, status, void_reason, voided_at,
                       created_at, updated_at)
  select
    b.id, b.family_id, b.reunion_id, b.member_id,
    case when b.sub_event_id is null then 'general_fund' else 'event' end,
    case when b.amount_owed > 0 then s.id end,
    b.sub_event_id,
    coalesce(se.name, 'General fund'),
    case when s.id is not null and b.amount_owed > 0
              and round(b.amount_owed * 100)::bigint % s.headcount = 0
         then s.headcount else 1 end,
    case when s.id is not null and b.amount_owed > 0
              and round(b.amount_owed * 100)::bigint % s.headcount = 0
         then round(b.amount_owed * 100)::bigint / s.headcount
         else round(b.amount_owed * 100)::bigint end,
    case when b.amount_owed > 0 then 'active' else 'void' end,
    case when b.amount_owed > 0 then null else 'Nothing owed when the ledger was converted' end,
    case when b.amount_owed > 0 then null else now() end,
    coalesce((select min(p.created_at) from payments_legacy p where p.balance_id = b.id), b.updated_at),
    b.updated_at
  from balances_legacy b
  left join sub_events se on se.id = b.sub_event_id
  left join signups s on s.sub_event_id = b.sub_event_id and s.member_id = b.member_id
  where b.amount_owed > 0 or exists (select 1 from payments_legacy p where p.balance_id = b.id);

  insert into payments (id, family_id, reunion_id, payer_member_id, method, amount_cents, status,
                        stripe_checkout_session_id, stripe_payment_intent_id, stripe_payment_method,
                        note, paid_at, confirmed_by, confirmed_at, created_by, created_at)
  select
    p.id, p.family_id, p.reunion_id, b.member_id,
    case when p.method = 'stripe'
         then case when p.stripe_payment_method = 'us_bank_account' then 'stripe_ach' else 'stripe_card' end
         else p.method end,
    round(p.amount * 100)::bigint,
    case when p.status = 'pending' then 'pending_confirmation' else 'succeeded' end,
    p.stripe_session_id, p.stripe_payment_intent_id, p.stripe_payment_method,
    p.note,
    p.paid_at,
    case when p.status = 'confirmed' and p.method <> 'stripe' and p.recorded_by <> b.member_id
         then p.recorded_by end,
    case when p.status = 'confirmed' and p.method <> 'stripe' and p.recorded_by <> b.member_id
         then p.paid_at end,
    coalesce(p.recorded_by, b.member_id),
    p.created_at
  from payments_legacy p
  join balances_legacy b on b.id = p.balance_id
  where p.amount > 0;

  insert into payment_allocations (family_id, payment_id, charge_id, amount_cents, created_at)
  select p.family_id, p.id, p.balance_id, round(p.amount * 100)::bigint, p.created_at
  from payments_legacy p
  where p.amount > 0;

  for r in select * from payments_legacy where amount < 0 order by paid_at, created_at loop
    select np.id into v_target
    from payments np
    join payment_allocations pa on pa.payment_id = np.id and pa.charge_id = r.balance_id
    where np.status in ('succeeded', 'partially_refunded')
      and payment_refundable_cents(np.id) >= round(-r.amount * 100)::bigint
    order by (np.stripe_payment_intent_id is not distinct from r.stripe_payment_intent_id) desc,
             np.paid_at desc
    limit 1;

    if v_target is null then
      raise exception 'Refund % ($%) matches no single earlier payment on its balance; split it by hand',
        r.id, -r.amount;
    end if;

    insert into refunds (family_id, payment_id, amount_cents, reason, status, stripe_refund_id,
                         requested_by, created_at)
    values (r.family_id, v_target, round(-r.amount * 100)::bigint,
            coalesce(nullif(trim(r.note), ''), 'Recorded before the ledger was converted'),
            'pending', r.stripe_refund_id, r.recorded_by, r.created_at)
    returning id into v_refund;
    perform settle_refund(v_refund, 'succeeded', 'system');
  end loop;

  -- Every member's totals per reunion, old against new, to the cent.
  select count(*), string_agg(format('%s/%s owed %s→%s paid %s→%s',
           coalesce(o.member_id, n.payer_member_id), coalesce(o.reunion_id, n.reunion_id),
           coalesce(o.owed, 0), coalesce(n.owed_cents, 0), coalesce(o.paid, 0), coalesce(n.paid_cents, 0)), '; ')
    into v_bad, v_detail
  from (
    select member_id, reunion_id,
           sum(round(amount_owed * 100))::bigint as owed,
           sum(round(amount_paid * 100))::bigint as paid
    from balances_legacy group by 1, 2
  ) o
  full join member_reunion_balances n
    on n.payer_member_id = o.member_id and n.reunion_id = o.reunion_id
  where coalesce(o.owed, 0) <> coalesce(n.owed_cents, 0)
     or coalesce(o.paid, 0) <> coalesce(n.paid_cents, 0);

  if v_bad > 0 then
    raise exception 'Converted ledger does not match the old one for % member(s): %', v_bad, v_detail;
  end if;

  raise notice 'Converted % charge(s), % payment(s), % refund(s); every total matches.',
    (select count(*) from charges), (select count(*) from payments), (select count(*) from refunds);
end $$;

-- Receipts already sent keep pointing at the same payment ids.
alter table email_sends drop constraint email_sends_payment_id_fkey;
delete from email_sends where payment_id is not null and payment_id not in (select id from payments);
alter table email_sends add constraint email_sends_payment_id_fkey
  foreign key (payment_id) references payments(id) on delete cascade;

drop table payments_legacy;
drop table balances_legacy;
drop function if exists payments_sync_balance();
drop function if exists recalc_balance(uuid);
drop function if exists balances_derive_status();

-- Only now: the conversion above must not create charges of its own.
create trigger signups_sync_charge after insert or update of headcount on signups
  for each row execute function signups_sync_charge();
create trigger signups_void_charge before delete on signups
  for each row execute function signups_void_charge();
create trigger signups_reprice_after_delete after delete on signups
  for each row execute function signups_reprice_after_delete();

-- ============================================================
-- 10. Treasurer everywhere committee was
-- ============================================================
--
-- Sixty-odd policies say get_my_role() in ('committee', 'admin'). Treasurer is
-- committee and more, so each is recreated with treasurer added, word for word
-- otherwise. A check at the end refuses to finish if any is left.

do $$
declare
  r record;
  v_old constant text := '''committee''::text, ''admin''::text';
  v_new constant text := '''committee''::text, ''treasurer''::text, ''admin''::text';
  v_roles text;
  v_left integer;
begin
  for r in
    select * from pg_policies
    where coalesce(qual, '') || coalesce(with_check, '') like '%' || v_old || '%'
  loop
    select string_agg(case when x = 'public' then 'public' else quote_ident(x) end, ', ')
      into v_roles from unnest(r.roles) x;
    execute format('drop policy %I on %I.%I', r.policyname, r.schemaname, r.tablename);
    execute format('create policy %I on %I.%I as %s for %s to %s %s %s',
      r.policyname, r.schemaname, r.tablename, r.permissive, r.cmd, v_roles,
      case when r.qual is not null then 'using (' || replace(r.qual, v_old, v_new) || ')' else '' end,
      case when r.with_check is not null then 'with check (' || replace(r.with_check, v_old, v_new) || ')' else '' end);
  end loop;

  select count(*) into v_left from pg_policies
  where coalesce(qual, '') || coalesce(with_check, '') like '%''committee''%'
    and coalesce(qual, '') || coalesce(with_check, '') not like '%''treasurer''%';
  if v_left > 0 then
    raise exception '% policies name committee without treasurer', v_left;
  end if;
end $$;

-- ============================================================
-- 11. Functions that named the old tables
-- ============================================================
--
-- Recreated from their current definitions with only the money lines changed,
-- so nothing else in them can drift. Each replacement must match exactly once.

create or replace function pg_temp.patch_function(p_sig regprocedure, p_find text, p_replace text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_sig);
  v_hits integer := (length(v_def) - length(replace(v_def, p_find, ''))) / greatest(length(p_find), 1);
begin
  if v_hits = 0 then
    raise exception 'patch_function: % does not contain %', p_sig, p_find;
  end if;
  execute replace(v_def, p_find, p_replace);
end $$;

-- The preview counts delete_member, delete_reunion and delete_my_account
-- report before anything is destroyed. Keys and units (dollars) unchanged.
select pg_temp.patch_function('delete_member(uuid)'::regprocedure,
  '(select count(*) from balances where member_id = p_member)',
  '(select count(*) from charges where payer_member_id = p_member and status = ''active'')');
select pg_temp.patch_function('delete_member(uuid)'::regprocedure,
  '(select sum(amount_owed) from balances where member_id = p_member)',
  '(select sum(owed_cents) / 100.0 from member_reunion_balances where payer_member_id = p_member)');
select pg_temp.patch_function('delete_member(uuid)'::regprocedure,
  '(select sum(amount_paid) from balances where member_id = p_member)',
  '(select sum(paid_cents) / 100.0 from member_reunion_balances where payer_member_id = p_member)');

select pg_temp.patch_function('delete_reunion(uuid)'::regprocedure,
  '(select count(*) from balances where reunion_id = p_reunion)',
  '(select count(*) from charges where reunion_id = p_reunion and status = ''active'')');
select pg_temp.patch_function('delete_reunion(uuid)'::regprocedure,
  '(select sum(amount_owed) from balances where reunion_id = p_reunion)',
  '(select sum(owed_cents) / 100.0 from member_reunion_balances where reunion_id = p_reunion)');
select pg_temp.patch_function('delete_reunion(uuid)'::regprocedure,
  '(select sum(amount_paid) from balances where reunion_id = p_reunion)',
  '(select sum(paid_cents) / 100.0 from member_reunion_balances where reunion_id = p_reunion)');

select pg_temp.patch_function('delete_my_account()'::regprocedure,
  '(select count(*) from balances where member_id = any(v_ids))',
  '(select count(*) from charges where payer_member_id = any(v_ids) and status = ''active'')');
select pg_temp.patch_function('delete_my_account()'::regprocedure,
  '(select sum(amount_owed) from balances where member_id = any(v_ids))',
  '(select sum(owed_cents) / 100.0 from member_reunion_balances where payer_member_id = any(v_ids))');
select pg_temp.patch_function('delete_my_account()'::regprocedure,
  '(select sum(amount_paid) from balances where member_id = any(v_ids))',
  '(select sum(paid_cents) / 100.0 from member_reunion_balances where payer_member_id = any(v_ids))');

-- merge_members: the same refusal, now about two active charges for one event;
-- charges and payments follow the kept profile; treasurer ranks above committee.
select pg_temp.patch_function('merge_members(uuid,uuid)'::regprocedure,
$f$  from balances bs
  left join sub_events se on se.id = bs.sub_event_id
  where bs.member_id = p_source
    and exists (
      select 1 from balances bt
      where bt.member_id = p_target
        and bt.reunion_id = bs.reunion_id
        and bt.sub_event_id is not distinct from bs.sub_event_id
    );$f$,
$f$  from charges bs
  left join sub_events se on se.id = bs.sub_event_id
  where bs.payer_member_id = p_source and bs.status = 'active'
    and exists (
      select 1 from charges bt
      where bt.payer_member_id = p_target and bt.status = 'active'
        and bt.reunion_id = bs.reunion_id
        and bt.sub_event_id is not distinct from bs.sub_event_id
    );

  -- The kept profile confirmed a payment of the duplicate's: after the merge
  -- that would be somebody confirming their own payment.
  if exists (select 1 from payments where payer_member_id = p_source and confirmed_by = p_target)
     or exists (select 1 from payments where payer_member_id = p_target and confirmed_by = p_source) then
    raise exception
      'One of these profiles confirmed a payment made by the other. Ask another treasurer to re-confirm it first.'
      using errcode = 'check_violation';
  end if;$f$);

select pg_temp.patch_function('merge_members(uuid,uuid)'::regprocedure,
  'update balances set member_id = p_target where member_id = p_source;',
  'update charges set payer_member_id = p_target where payer_member_id = p_source;');

select pg_temp.patch_function('merge_members(uuid,uuid)'::regprocedure,
  'update payments set member_id = p_target where member_id = p_source;',
  'update payments set created_by = p_target where created_by = p_source;
  update payments set confirmed_by = p_target where confirmed_by = p_source;
  update refunds set requested_by = p_target where requested_by = p_source;
  update charges set created_by = p_target where created_by = p_source;
  update charges set voided_by = p_target where voided_by = p_source;
  -- payments_guard refuses a payer change unless a merge says so.
  perform set_config(''homekin.merging'', ''on'', true);
  update payments set payer_member_id = p_target where payer_member_id = p_source;');

select pg_temp.patch_function('merge_members(uuid,uuid)'::regprocedure,
  'v_report := v_report || jsonb_build_object(''payments_moved'', v_count);',
  'v_report := v_report || jsonb_build_object(''payments_moved'', v_count);
  perform set_config(''homekin.merging'', ''off'', true);');

select pg_temp.patch_function('merge_members(uuid,uuid)'::regprocedure,
  'when ''committee'' in (v_target.role, v_source.role) then ''committee''',
  'when ''treasurer'' in (v_target.role, v_source.role) then ''treasurer''
      when ''committee'' in (v_target.role, v_source.role) then ''committee''');

do $$
declare
  v_left text;
begin
  select string_agg(p.oid::regprocedure::text, ', ') into v_left
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public'
    and (p.prosrc ~ 'from balances\M' or p.prosrc ~ 'update balances\M'
         or p.prosrc ~ 'payments set member_id' or p.prosrc ~ 'payments where member_id');
  if v_left is not null then
    raise exception 'Functions still use the old ledger: %', v_left;
  end if;
end $$;

-- ============================================================
-- 12. Webhook log: livemode and attempts
-- ============================================================

alter table webhook_events
  add column livemode boolean,
  add column attempts integer not null default 0,
  -- 'processed' or 'ignored' once finished; null while in flight or failed.
  add column outcome text check (outcome in ('processed', 'ignored'));

update webhook_events set outcome = 'processed', attempts = 1 where processed_at is not null;

drop function claim_webhook_event(text, text);
create function claim_webhook_event(p_event_id text, p_type text, p_livemode boolean default null)
returns boolean
language plpgsql
as $$
declare
  v_claimed boolean;
begin
  insert into webhook_events (stripe_event_id, type, livemode, attempts)
  values (p_event_id, p_type, p_livemode, 1)
  on conflict (stripe_event_id) do update
    set received_at = now(), error = null, attempts = webhook_events.attempts + 1
    where webhook_events.processed_at is null
      and (
        webhook_events.error is not null
        or webhook_events.received_at < now() - interval '5 minutes'
      )
  returning true into v_claimed;

  return coalesce(v_claimed, false);
end $$;

drop function complete_webhook_event(text, text);
create function complete_webhook_event(p_event_id text, p_error text default null, p_outcome text default 'processed')
returns void
language sql
as $$
  update webhook_events
  set processed_at = case when p_error is null then now() else null end,
      outcome = case when p_error is null then p_outcome else null end,
      error = p_error
  where stripe_event_id = p_event_id;
$$;

-- ============================================================
-- 13. Who may call what
-- ============================================================
--
-- Every money function is for the service role only. Named individually as 036
-- does: a Supabase project can grant execute to anon and authenticated by
-- default, and a revoke from public does not take that away.

do $$
declare
  v_fn regprocedure;
begin
  foreach v_fn in array array[
    'payment_audit(uuid,uuid,text,text,uuid,text,text,text,bigint,jsonb)',
    'money_actor(uuid,uuid)',
    'apply_payment_status(uuid,text,uuid,text,text,jsonb)',
    'event_unit_price_cents(uuid)',
    'reprice_group_event(uuid)',
    'signups_sync_charge()',
    'signups_void_charge()',
    'signups_reprice_after_delete()',
    'create_stripe_payment(uuid,uuid,uuid[],bigint,text)',
    'attach_checkout_session(uuid,text)',
    'sync_stripe_payment(uuid,text,text,text,text,bigint,text,text)',
    'create_manual_payment(uuid,uuid,uuid,uuid[],bigint,text,text,text,timestamptz)',
    'confirm_manual_payment(uuid,uuid)',
    'reject_manual_payment(uuid,uuid,text)',
    'settle_refund(uuid,text,text)',
    'create_refund(uuid,uuid,bigint,text)',
    'attach_stripe_refund(uuid,text)',
    'sync_stripe_refund(text,text,bigint,text,uuid)',
    'claim_webhook_event(text,text,boolean)',
    'complete_webhook_event(text,text,text)'
  ]::regprocedure[] loop
    execute format('revoke execute on function %s from public, anon, authenticated', v_fn);
    execute format('grant execute on function %s to service_role', v_fn);
  end loop;
end $$;
