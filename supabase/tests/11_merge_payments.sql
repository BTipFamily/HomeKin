\set ON_ERROR_STOP on

-- Merging duplicate profiles must not destroy money records.
--
-- The invariant: what a family has paid is derived from an immutable ledger.
-- A merge moves charges to the surviving profile, so if it does not also move
-- the payments allocated to them, those payments cascade away with the removed
-- profile and a settled charge silently reopens.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

delete from members;
delete from auth.users;
delete from reunions;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000002a1', 'keep@x.com'),
  ('00000000-0000-0000-0000-0000000002a2', 'dupe@x.com'),
  ('00000000-0000-0000-0000-0000000002a3', 'boss@x.com');

insert into members (id, auth_user_id, name, email, role) values
  ('1a000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000002a1', 'Keep', 'keep@x.com', 'member'),
  ('1a000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000002a2', 'Dupe', 'dupe@x.com', 'member'),
  ('1a000000-0000-0000-0000-000000000003', '00000000-0000-0000-0000-0000000002a3', 'Boss', 'boss@x.com', 'admin');

insert into reunions (id, name, year) values
  ('2a000000-0000-0000-0000-000000000001', 'Reunion', 2027);
insert into sub_events (id, reunion_id, name, date, cost_per_person) values
  ('3a000000-0000-0000-0000-000000000001', '2a000000-0000-0000-0000-000000000001', 'Banquet', '2027-08-01', 100);

-- Only the duplicate profile owes and has paid. Deliberately no charge on the
-- surviving profile, so the merge is not refused for a charge conflict.
select test_charge('1a000000-0000-0000-0000-000000000002', '2a000000-0000-0000-0000-000000000001',
                   '3a000000-0000-0000-0000-000000000001', 10000, 1, 'event', '4a000000-0000-0000-0000-000000000001');

do $$
declare v_card uuid;
begin
  v_card := test_pay('4a000000-0000-0000-0000-000000000001', 6000, 'stripe_card');
  update payments set stripe_checkout_session_id = 'cs_test_merge_1' where id = v_card;
  perform test_pay('4a000000-0000-0000-0000-000000000001', 4000, 'zelle');
  update payments set confirmed_by = '1a000000-0000-0000-0000-000000000003', confirmed_at = now()
  where method = 'zelle';
end $$;

do $$
begin
  perform assert('the duplicate profile has paid in full before the merge',
    (select paid_cents = 10000 and payable_cents = 0 from charge_balances
     where charge_id = '4a000000-0000-0000-0000-000000000001'));
  perform assert('with two payments on the ledger',
    (select count(*) from payment_allocations where charge_id = '4a000000-0000-0000-0000-000000000001') = 2);
end $$;

do $$
declare v_report jsonb;
begin
  set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000002a3';
  v_report := merge_members(
    '1a000000-0000-0000-0000-000000000002',
    '1a000000-0000-0000-0000-000000000001'
  );

  perform assert('the merge reports moving the payments',
    (v_report ->> 'payments_moved')::int = 2);

  perform assert('both payments survive the merge, on the surviving profile',
    (select count(*) from payments where payer_member_id = '1a000000-0000-0000-0000-000000000001') = 2);
  perform assert('the charge moved with them',
    (select payer_member_id from charges where id = '4a000000-0000-0000-0000-000000000001')
      = '1a000000-0000-0000-0000-000000000001');
  perform assert('the charge still reads as paid in full',
    (select paid_cents = 10000 and payable_cents = 0 from charge_balances
     where charge_id = '4a000000-0000-0000-0000-000000000001'));
  perform assert('the Stripe payment keeps its session id, so a replay still cannot double-count',
    (select count(*) from payments where stripe_checkout_session_id = 'cs_test_merge_1') = 1);
  perform assert('the confirmer is kept',
    (select confirmed_by from payments where method = 'zelle') = '1a000000-0000-0000-0000-000000000003');
end $$;

-- ---- a merge that would make someone the confirmer of their own payment ----
insert into members (id, name, email) values ('1a000000-0000-0000-0000-000000000004', 'Boss dupe', 'boss2@x.com');
do $$
declare v_msg text;
begin
  -- Boss confirmed Keep's Zelle payment; merging Keep into Boss would put Boss
  -- on both sides of it.
  begin
    perform merge_members('1a000000-0000-0000-0000-000000000001', '1a000000-0000-0000-0000-000000000003');
    perform assert('merging a payer into their confirmer is refused', false);
  exception when check_violation then
    get stacked diagnostics v_msg = message_text;
    perform assert('merging a payer into their confirmer is refused', v_msg like '%confirmed a payment%');
  end;
  perform assert('and nothing moved',
    (select count(*) from payments where payer_member_id = '1a000000-0000-0000-0000-000000000001') = 2);
end $$;

\echo ''
\echo '########## ALL MERGE PAYMENT ASSERTIONS PASSED ##########'
