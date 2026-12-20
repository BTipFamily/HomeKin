\set ON_ERROR_STOP on
-- Query results are noise here; the PASS notices go to stderr and still show.
\o /dev/null

-- 042: card payment records are kept. Deleting anything that would cascade
-- into a card payment that took (or may still take) money is refused, whatever
-- the path; failed and cancelled checkouts, payments refunded in full, and
-- manual payments still go.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

create or replace function assert_raises(label text, p_sql text, p_state text) returns void language plpgsql as $$
declare v_state text;
begin
  begin
    execute p_sql;
  exception when others then
    get stacked diagnostics v_state = returned_sqlstate;
    if v_state = p_state then
      raise notice 'PASS  %', label;
      return;
    end if;
    raise exception 'FAIL  % (raised % instead of %: %)', label, v_state, p_state, sqlerrm;
  end;
  raise exception 'FAIL  % (did not raise)', label;
end $$;

-- ---- fixture ----
set request.jwt.claim.sub = '';
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug = 'fam-21';

insert into families (id, name, slug, status) values
  ('21f00000-0000-0000-0000-000000000001', 'Family 21', 'fam-21', 'active');
insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000021a1', 'admin21@x.com'),
  ('00000000-0000-0000-0000-0000000021b1', 'pat21@x.com');
-- A admin, P payer (with a login), O and M without logins, D a duplicate of P.
insert into members (id, family_id, name, email, role, auth_user_id) values
  ('21100000-0000-0000-0000-00000000000a', '21f00000-0000-0000-0000-000000000001', 'Ada', 'admin21@x.com', 'admin', '00000000-0000-0000-0000-0000000021a1'),
  ('21100000-0000-0000-0000-00000000000b', '21f00000-0000-0000-0000-000000000001', 'Pat', 'pat21@x.com', 'member', '00000000-0000-0000-0000-0000000021b1'),
  ('21100000-0000-0000-0000-00000000000c', '21f00000-0000-0000-0000-000000000001', 'Ozzie', 'ozzie21@x.com', 'member', null),
  ('21100000-0000-0000-0000-00000000000d', '21f00000-0000-0000-0000-000000000001', 'Pat (old)', 'pat.old21@x.com', 'member', null),
  ('21100000-0000-0000-0000-00000000000e', '21f00000-0000-0000-0000-000000000001', 'Mo', 'mo21@x.com', 'member', null);
insert into reunions (id, family_id, name, year) values
  ('21200000-0000-0000-0000-000000000001', '21f00000-0000-0000-0000-000000000001', 'Kept', 2027),
  ('21200000-0000-0000-0000-000000000002', '21f00000-0000-0000-0000-000000000001', 'Gone', 2028);
insert into sub_events (id, reunion_id, name, date, cost_per_person) values
  ('21300000-0000-0000-0000-000000000001', '21200000-0000-0000-0000-000000000001', 'Banquet', '2027-08-01', 20),
  ('21300000-0000-0000-0000-000000000002', '21200000-0000-0000-0000-000000000001', 'Picnic', '2027-08-02', 10),
  ('21300000-0000-0000-0000-000000000003', '21200000-0000-0000-0000-000000000002', 'Dinner', '2028-08-01', 30);
insert into signups (sub_event_id, member_id, headcount) values
  ('21300000-0000-0000-0000-000000000001', '21100000-0000-0000-0000-00000000000b', 1),
  ('21300000-0000-0000-0000-000000000001', '21100000-0000-0000-0000-00000000000c', 1),
  ('21300000-0000-0000-0000-000000000002', '21100000-0000-0000-0000-00000000000d', 1),
  ('21300000-0000-0000-0000-000000000003', '21100000-0000-0000-0000-00000000000c', 1),
  ('21300000-0000-0000-0000-000000000003', '21100000-0000-0000-0000-00000000000e', 1);

create or replace function t21_card(p_payer uuid, p_reunion uuid) returns uuid language sql as $$
  select (create_stripe_payment(p_payer, p_reunion,
    array(select id from charges where payer_member_id = p_payer and reunion_id = p_reunion),
    200000) ->> 'payment_id')::uuid
$$;

-- ---- an open checkout is kept ----
do $$
declare p uuid;
begin
  p := t21_card('21100000-0000-0000-0000-00000000000b', '21200000-0000-0000-0000-000000000001');
  perform assert('a checkout was started', (select status from payments where id = p) = 'pending');
end $$;

select assert_raises('an open checkout blocks deleting its payer directly',
  $q$delete from members where id = '21100000-0000-0000-0000-00000000000b'$q$, '23001');

-- ---- a paid card payment is kept, on every path ----
select sync_stripe_payment(
  (select id from payments where payer_member_id = '21100000-0000-0000-0000-00000000000b'),
  'succeeded', 'pi_21p');

set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000021a1';
select assert_raises('an admin cannot delete a reunion with a paid card payment',
  $q$select delete_reunion('21200000-0000-0000-0000-000000000001')$q$, '23001');
select assert_raises('an admin cannot delete a member with a paid card payment',
  $q$select delete_member('21100000-0000-0000-0000-00000000000b')$q$, '23001');

set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000021b1';
select assert_raises('the payer cannot delete their own account',
  $q$select delete_my_account()$q$, '23001');

set request.jwt.claim.sub = '';
select assert_raises('a direct delete of the payment itself is refused',
  $q$delete from payments where payer_member_id = '21100000-0000-0000-0000-00000000000b'$q$, '23001');
-- Refused either by 042 or by an older foreign key that fires first in the
-- cascade (the audit log keeps its family); what matters is that nothing goes.
do $$
begin
  begin
    delete from families where id = '21f00000-0000-0000-0000-000000000001';
    perform assert('deleting the whole family is refused', false);
  exception when restrict_violation or foreign_key_violation then
    perform assert('deleting the whole family is refused', true);
  end;
end $$;

do $$
begin
  perform assert('refused deletes left the reunion, the payer and the payment',
    exists (select 1 from reunions where id = '21200000-0000-0000-0000-000000000001')
    and exists (select 1 from members where id = '21100000-0000-0000-0000-00000000000b')
    and (select count(*) from payments where payer_member_id = '21100000-0000-0000-0000-00000000000b'
           and status = 'succeeded') = 1);
end $$;

-- ---- a partial refund leaves money in the payment: still kept ----
do $$
declare v_payment uuid; v_refund uuid;
begin
  select id into v_payment from payments where payer_member_id = '21100000-0000-0000-0000-00000000000b';
  v_refund := create_refund('21100000-0000-0000-0000-00000000000a', v_payment, 500, 'One fewer');
  perform sync_stripe_refund('pi_21p', 're_21p1', 500, 'succeeded', v_refund);
  perform assert('the payment is partly refunded',
    (select status from payments where id = v_payment) = 'partially_refunded');
end $$;

set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000021a1';
select assert_raises('a partly refunded card payment still blocks deleting its payer',
  $q$select delete_member('21100000-0000-0000-0000-00000000000b')$q$, '23001');

-- ---- failed and cancelled checkouts do not block ----
do $$
declare f uuid; c uuid;
begin
  f := t21_card('21100000-0000-0000-0000-00000000000c', '21200000-0000-0000-0000-000000000002');
  perform sync_stripe_payment(f, 'failed', null, null, null, null, 'Payment did not go through', 'webhook');
  c := t21_card('21100000-0000-0000-0000-00000000000c', '21200000-0000-0000-0000-000000000002');
  perform sync_stripe_payment(c, 'canceled', null, null, null, null, 'Checkout expired', 'webhook');
  perform assert('the member has only a failed and a cancelled checkout',
    (select array_agg(status order by status) from payments
      where payer_member_id = '21100000-0000-0000-0000-00000000000c') = array['canceled', 'failed']);
end $$;

-- ---- a manual payment does not block ----
select create_manual_payment('21100000-0000-0000-0000-00000000000a', '21100000-0000-0000-0000-00000000000e',
  '21200000-0000-0000-0000-000000000002',
  array(select id from charges where payer_member_id = '21100000-0000-0000-0000-00000000000e'), 3000, 'zelle');

do $$
begin
  perform delete_member('21100000-0000-0000-0000-00000000000c');
  perform assert('a member with only failed and cancelled checkouts can be deleted',
    not exists (select 1 from members where id = '21100000-0000-0000-0000-00000000000c')
    and not exists (select 1 from payments where payer_member_id = '21100000-0000-0000-0000-00000000000c'));

  perform delete_member('21100000-0000-0000-0000-00000000000e');
  perform assert('a member with only a manual payment can be deleted',
    not exists (select 1 from members where id = '21100000-0000-0000-0000-00000000000e'));

  perform delete_reunion('21200000-0000-0000-0000-000000000002');
  perform assert('a reunion with no kept card payments can be deleted',
    not exists (select 1 from reunions where id = '21200000-0000-0000-0000-000000000002'));
end $$;

-- ---- merging a duplicate still works: its payments move, nothing is erased ----
do $$
declare d uuid;
begin
  d := t21_card('21100000-0000-0000-0000-00000000000d', '21200000-0000-0000-0000-000000000001');
  perform sync_stripe_payment(d, 'succeeded', 'pi_21d');
  perform merge_members('21100000-0000-0000-0000-00000000000d', '21100000-0000-0000-0000-00000000000b');
  perform assert('merging a duplicate with a card payment succeeds',
    not exists (select 1 from members where id = '21100000-0000-0000-0000-00000000000d'));
  perform assert('the duplicate''s card payment moved to the kept profile',
    (select payer_member_id from payments where id = d) = '21100000-0000-0000-0000-00000000000b');
end $$;

-- ---- refunded in full: nothing left to keep ----
do $$
declare v_payment uuid; v_refund uuid;
begin
  select id into v_payment from payments where stripe_payment_intent_id = 'pi_21p';
  v_refund := create_refund('21100000-0000-0000-0000-00000000000a', v_payment, 1500, 'Cannot come');
  perform sync_stripe_refund('pi_21p', 're_21p2', 1500, 'succeeded', v_refund);
  perform assert('the first payment is fully refunded',
    (select status from payments where id = v_payment) = 'refunded');
end $$;

select assert_raises('one refunded payment does not free a payer with another still paid',
  $q$select delete_member('21100000-0000-0000-0000-00000000000b')$q$, '23001');

do $$
declare v_payment uuid; v_refund uuid;
begin
  select id into v_payment from payments where stripe_payment_intent_id = 'pi_21d';
  v_refund := create_refund('21100000-0000-0000-0000-00000000000a', v_payment, 1000, 'Cannot come');
  perform assert('a refund still on its way leaves the payment kept',
    (select status from payments where id = v_payment) = 'succeeded');
  perform sync_stripe_refund('pi_21d', 're_21d', 1000, 'succeeded', v_refund);
end $$;

-- The reunion goes inside a block that is rolled back, so the payer is still
-- there to delete their own account next.
do $$
begin
  begin
    perform delete_reunion('21200000-0000-0000-0000-000000000001');
    perform assert('a reunion whose card payments were all refunded can be deleted',
      not exists (select 1 from reunions where id = '21200000-0000-0000-0000-000000000001'));
    raise exception 'undo' using errcode = 'P0U21';
  exception when sqlstate 'P0U21' then null;
  end;
end $$;

set request.jwt.claim.sub = '00000000-0000-0000-0000-0000000021b1';
do $$
declare v_payments uuid[];
begin
  select array_agg(id) into v_payments from payments
    where payer_member_id = '21100000-0000-0000-0000-00000000000b';
  perform delete_my_account();
  perform assert('a payer whose card payments were all refunded can delete their account',
    not exists (select 1 from members where id = '21100000-0000-0000-0000-00000000000b')
    and not exists (select 1 from payments where id = any(v_payments)));
  perform assert('the audit log still has the refunded payments',
    (select count(distinct entity_id) from payment_audit_log
      where entity_type = 'payment' and entity_id = any(v_payments)) = 2);
  perform assert('a late refund event for a deleted payment is ignored, not an error',
    sync_stripe_refund('pi_21p', 're_21p2', 1500, 'succeeded') = false);
end $$;

set request.jwt.claim.sub = '';

\echo
\echo '########## ALL KEPT CARD PAYMENT ASSERTIONS PASSED ##########'
