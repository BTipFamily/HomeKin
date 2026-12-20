\set ON_ERROR_STOP on

-- 044: a dispute survives whatever order Stripe's events arrive in.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

-- ---- fixture ----
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug = 'fam-23';

insert into families (id, name, slug, status) values
  ('23f00000-0000-0000-0000-000000000001', 'Family 23', 'fam-23', 'active');
insert into members (id, family_id, name, email, role) values
  ('23100000-0000-0000-0000-000000000001', '23f00000-0000-0000-0000-000000000001', 'Pat', 'pat23@x.com', 'member');
insert into reunions (id, family_id, name, year) values
  ('23200000-0000-0000-0000-000000000001', '23f00000-0000-0000-0000-000000000001', 'R', 2027);
insert into sub_events (id, reunion_id, name, date, cost_per_person) values
  ('23300000-0000-0000-0000-000000000001', '23200000-0000-0000-0000-000000000001', 'Banquet', '2027-08-01', 40);
insert into signups (sub_event_id, member_id, headcount) values
  ('23300000-0000-0000-0000-000000000001', '23100000-0000-0000-0000-000000000001', 2);

create or replace function t23_start() returns uuid language sql as $$
  select (create_stripe_payment(
    '23100000-0000-0000-0000-000000000001', '23200000-0000-0000-0000-000000000001',
    array(select id from charges where payer_member_id = '23100000-0000-0000-0000-000000000001'),
    200000) ->> 'payment_id')::uuid
$$;

create or replace function t23_status(p uuid) returns text language sql as $$
  select status from payments where id = p
$$;

create or replace function t23_paid_cents() returns bigint language sql as $$
  select paid_cents from charge_balances where payer_member_id = '23100000-0000-0000-0000-000000000001'
$$;

do $$
declare a uuid; b uuid; c uuid; r jsonb;
begin
  -- ---- a checkout event handled after the dispute ----
  a := t23_start();
  perform sync_stripe_payment(a, 'succeeded', 'pi_23a');
  r := stripe_dispute('pi_23a', 'dp_a', 'created', 'needs_response');
  perform assert('a dispute reports the status it left the payment in', r ->> 'status' = 'disputed');
  perform assert('a late checkout event changes nothing on a disputed payment',
    not sync_stripe_payment(a, 'succeeded', 'pi_23a', null, null, 262));
  perform assert('so it stays disputed', t23_status(a) = 'disputed');
  perform assert('though the fee is still recorded',
    (select stripe_fee_cents from payments where id = a) = 262);
  perform stripe_dispute('pi_23a', 'dp_a', 'closed', 'won');
  perform assert('and winning the dispute still puts it back', t23_status(a) = 'succeeded');

  -- ---- a loss whose opening we never heard ----
  perform stripe_dispute('pi_23a', 'dp_a2', 'closed', 'won');
  perform assert('a win we never heard open changes nothing', t23_status(a) = 'succeeded');
  r := stripe_dispute('pi_23a', 'dp_a3', 'closed', 'lost');
  perform assert('a loss we never heard open is still recorded',
    (r ->> 'changed')::boolean and r ->> 'status' = 'refunded' and t23_status(a) = 'refunded');
  perform assert('and the money is owed again', t23_paid_cents() = 0);
  perform assert('once only',
    not (stripe_dispute('pi_23a', 'dp_a3', 'closed', 'lost') ->> 'changed')::boolean
      and (select count(*) from refunds where payment_id = a) = 1);
  perform assert('and the opening, heard late, does not reopen it',
    not (stripe_dispute('pi_23a', 'dp_a3', 'created', 'needs_response') ->> 'changed')::boolean
      and t23_status(a) = 'refunded');

  -- ---- a loss after a partial refund ----
  b := t23_start();
  perform sync_stripe_payment(b, 'succeeded', 'pi_23b');
  perform sync_stripe_refund('pi_23b', 're_23b', 1000, 'succeeded');
  perform stripe_dispute('pi_23b', 'dp_b', 'closed', 'lost');
  perform assert('an unheard loss takes only what a partial refund left',
    t23_status(b) = 'refunded'
      and (select amount_cents from refunds where payment_id = b and reason like 'Dispute lost%') = 7000);

  -- ---- a dispute on a payment that has not settled here ----
  c := t23_start();
  perform sync_stripe_payment(c, 'processing', 'pi_23c', 'stripe_ach');
  r := stripe_dispute('pi_23c', 'dp_c', 'created', 'needs_response');
  perform assert('a dispute before the payment settles is handed back, not recorded',
    r ->> 'status' = 'processing' and not (r ->> 'changed')::boolean and t23_status(c) = 'processing');
  perform assert('and leaves no refused move in the audit log',
    not exists (select 1 from payment_audit_log where entity_id = c and action = 'transition_refused'));
  perform sync_stripe_payment(c, 'succeeded', 'pi_23c');
  r := stripe_dispute('pi_23c', 'dp_c', 'created', 'needs_response');
  perform assert('once it has settled the dispute goes in',
    (r ->> 'changed')::boolean and t23_status(c) = 'disputed');

  -- ---- the functions stay private ----
  perform assert('signed-in users still cannot call either function',
    not has_function_privilege('authenticated', 'stripe_dispute(text,text,text,text)', 'execute')
      and not has_function_privilege('authenticated',
        'sync_stripe_payment(uuid,text,text,text,text,bigint,text,text)', 'execute'));
end $$;

drop function t23_start();
drop function t23_status(uuid);
drop function t23_paid_cents();
