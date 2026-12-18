\set ON_ERROR_STOP on

-- Event booking modes and group price tiers.
--
-- The invariants: a direct event never creates money HomeKin is not holding;
-- a tier threshold is a fact about the whole event, so crossing it moves every
-- charge including ones already paid; and the headcount functions can see the
-- rows the signups select policy hides, which is what the capacity check and
-- the group price both depend on.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

delete from members;
delete from auth.users;
delete from reunions;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000005a1', 'ann@x.com'),
  ('00000000-0000-0000-0000-0000000005a2', 'bo@x.com');

insert into members (id, auth_user_id, name, email, role) values
  ('1d000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000005a1', 'Ann', 'ann@x.com', 'member'),
  ('1d000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000005a2', 'Bo', 'bo@x.com', 'member');

insert into reunions (id, name, year) values
  ('2d000000-0000-0000-0000-000000000001', 'Reunion', 2027);

insert into sub_events (id, reunion_id, name, date, cost_per_person, booking_mode) values
  ('3d000000-0000-0000-0000-000000000001', '2d000000-0000-0000-0000-000000000001',
   'Banquet', '2027-08-01', 50, 'homekin'),
  ('3d000000-0000-0000-0000-000000000002', '2d000000-0000-0000-0000-000000000001',
   'Boat tour', '2027-08-02', 80, 'direct'),
  ('3d000000-0000-0000-0000-000000000003', '2d000000-0000-0000-0000-000000000001',
   'Museum', '2027-08-03', 60, 'group');

-- ---- the mode itself ----
do $$
begin
  perform assert('events created before this migration default to homekin',
    (select booking_mode from sub_events
      where id = '3d000000-0000-0000-0000-000000000001') = 'homekin');

  begin
    update sub_events set booking_mode = 'raffle'
    where id = '3d000000-0000-0000-0000-000000000001';
    perform assert('an unknown booking mode is rejected', false);
  exception when check_violation then
    perform assert('an unknown booking mode is rejected', true);
  end;

  begin
    insert into signups (sub_event_id, member_id, headcount, external_amount)
    values ('3d000000-0000-0000-0000-000000000002', '1d000000-0000-0000-0000-000000000001', 1, -5);
    perform assert('a negative external amount is rejected', false);
  exception when check_violation then
    perform assert('a negative external amount is rejected', true);
  end;
end $$;

-- ---- price tiers ----
do $$
begin
  insert into event_price_tiers (sub_event_id, min_headcount, price_per_person) values
    ('3d000000-0000-0000-0000-000000000003', 10, 45),
    ('3d000000-0000-0000-0000-000000000003', 25, 35);

  begin
    insert into event_price_tiers (sub_event_id, min_headcount, price_per_person)
    values ('3d000000-0000-0000-0000-000000000003', 10, 40);
    perform assert('two prices for the same group size are rejected', false);
  exception when unique_violation then
    perform assert('two prices for the same group size are rejected', true);
  end;

  begin
    insert into event_price_tiers (sub_event_id, min_headcount, price_per_person)
    values ('3d000000-0000-0000-0000-000000000003', 0, 40);
    perform assert('a tier below one person is rejected', false);
  exception when check_violation then
    perform assert('a tier below one person is rejected', true);
  end;
end $$;

-- ---- headcount functions see what the select policy hides ----
do $$
begin
  insert into signups (sub_event_id, member_id, headcount) values
    ('3d000000-0000-0000-0000-000000000003', '1d000000-0000-0000-0000-000000000001', 6),
    ('3d000000-0000-0000-0000-000000000003', '1d000000-0000-0000-0000-000000000002', 3);

  -- The reason these functions exist: the signups select policy shows a member
  -- only their own row, so a direct query returns a total of just themselves
  -- and both the capacity check and the group price read far too low.
  --
  -- That policy is not exercised here — this harness runs as the table owner,
  -- for whom RLS is not enforced, which is why the suite tests functions rather
  -- than policies throughout. What is asserted is that the functions total the
  -- whole event, which is what the application relies on.
  set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000005a1';

  perform assert('the headcount function totals the whole event',
    event_headcount('3d000000-0000-0000-0000-000000000003') = 9);

  perform assert('and the plural version covers the reunion',
    (select headcount from event_headcounts('2d000000-0000-0000-0000-000000000001')
      where sub_event_id = '3d000000-0000-0000-0000-000000000003') = 9);

  perform assert('an event nobody has joined counts zero, not null',
    (select headcount from event_headcounts('2d000000-0000-0000-0000-000000000001')
      where sub_event_id = '3d000000-0000-0000-0000-000000000001') = 0);

  reset request.jwt.claim.sub;
end $$;

-- ---- a tier change moves every charge, including one already paid ----
-- Since 040 the database keeps group charges priced: each signup has a charge,
-- and every join, change or cancellation re-applies the tier rule to all of
-- them. Paying more than the new price reads as a credit, not an error.
do $$
declare
  v_ann uuid;
  v_bo uuid;
  v_payment uuid;
begin
  select id into v_ann from charges where payer_member_id = '1d000000-0000-0000-0000-000000000001'
    and sub_event_id = '3d000000-0000-0000-0000-000000000003';
  select id into v_bo from charges where payer_member_id = '1d000000-0000-0000-0000-000000000002'
    and sub_event_id = '3d000000-0000-0000-0000-000000000003';

  -- Nine people, below the 10-person tier: everyone at the standard $60.
  perform assert('a group signup gets a charge at the standard rate',
    (select quantity = 6 and unit_amount_cents = 6000 from charges where id = v_ann));
  perform assert('so does the other family',
    (select amount_cents = 18000 from charges where id = v_bo));

  -- Ann pays in full at the undiscounted rate.
  v_payment := test_pay(v_ann, 36000);
  perform assert('Ann is settled at the standard rate',
    (select payable_cents = 0 and paid_cents = 36000 from charge_balances where charge_id = v_ann));

  -- A tenth person arrives and the $45 tier unlocks. Ann: 6 x 45 = 270.
  insert into members (id, name, email) values ('1d000000-0000-0000-0000-000000000003', 'Cy', 'cy@x.com');
  insert into signups (sub_event_id, member_id, headcount) values
    ('3d000000-0000-0000-0000-000000000003', '1d000000-0000-0000-0000-000000000003', 1);

  perform assert('the newcomer pays the group rate',
    (select unit_amount_cents = 4500 from charges where payer_member_id = '1d000000-0000-0000-0000-000000000003'));
  perform assert('the early payer now holds a $90 credit',
    (select credit_cents = 9000 and payable_cents = 0 from charge_balances where charge_id = v_ann));
  perform assert('the family who had not paid simply owes less',
    (select payable_cents = 13500 from charge_balances where charge_id = v_bo));
  perform assert('every reprice is in the audit log',
    (select count(*) from payment_audit_log where action = 'group_repriced') = 2);

  -- Someone leaves, the group drops back under ten, the price returns.
  delete from signups where member_id = '1d000000-0000-0000-0000-000000000003';
  perform assert('losing the discount puts the price back and settles the credit',
    (select credit_cents = 0 and payable_cents = 0 from charge_balances where charge_id = v_ann));
  perform assert('the leaver''s charge is voided, not deleted',
    (select status = 'void' and void_reason = 'Signup cancelled' and signup_id is null
     from charges where payer_member_id = '1d000000-0000-0000-0000-000000000003'));

  -- A headcount change requantifies the charge.
  update signups set headcount = 2 where member_id = '1d000000-0000-0000-0000-000000000002'
    and sub_event_id = '3d000000-0000-0000-0000-000000000003';
  perform assert('a smaller party owes less',
    (select quantity = 2 and amount_cents = 12000 from charges where id = v_bo));
end $$;

-- ---- direct events bill nothing; homekin events bill at signup price ----
do $$
begin
  perform assert('a direct-booked event never creates a charge',
    not exists (select 1 from charges where sub_event_id = '3d000000-0000-0000-0000-000000000002'));

  insert into signups (sub_event_id, member_id, headcount) values
    ('3d000000-0000-0000-0000-000000000001', '1d000000-0000-0000-0000-000000000002', 2);
  update sub_events set cost_per_person = 75 where id = '3d000000-0000-0000-0000-000000000001';
  perform assert('editing an event''s price does not reprice existing charges',
    (select amount_cents = 10000 from charges where sub_event_id = '3d000000-0000-0000-0000-000000000001'));
end $$;

-- ---- cascades ----
do $$
begin
  delete from sub_events where id = '3d000000-0000-0000-0000-000000000003';
  perform assert('deleting an event takes its price tiers',
    (select count(*) from event_price_tiers
      where sub_event_id = '3d000000-0000-0000-0000-000000000003') = 0);
end $$;

\echo ''
\echo '########## ALL EVENT MODE ASSERTIONS PASSED ##########'
