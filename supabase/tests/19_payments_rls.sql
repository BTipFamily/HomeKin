\set ON_ERROR_STOP on

-- What signed-in people can see and do with money directly, through PostgREST
-- (040). Writes go only through the service-role functions tested in 07; here
-- every direct write must be refused and every read limited to what the role
-- allows. Runs as `authenticated`, the way 17 does.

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

create or replace function as_user(p_uid uuid, p_family uuid default null) returns void
language plpgsql as $$
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), false);
  perform set_config(
    'request.headers',
    case when p_family is null then '' else json_build_object('x-homekin-family', p_family)::text end,
    false
  );
end $$;

-- No grants here: the shim gives every table Supabase's defaults, so any write
-- refused below is refused by 040 itself.

-- ---- fixture (as superuser) ----
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug = 'fam-19';

insert into families (id, name, slug, status) values
  ('19f00000-0000-0000-0000-000000000001', 'Family 19', 'fam-19', 'active');

insert into auth.users (id, email) values
  ('19a00000-0000-0000-0000-000000000001', 'mia@x.com'),
  ('19a00000-0000-0000-0000-000000000002', 'ned@x.com'),
  ('19a00000-0000-0000-0000-000000000003', 'cal@x.com'),
  ('19a00000-0000-0000-0000-000000000004', 'tess@x.com');

insert into members (id, family_id, auth_user_id, name, email, role) values
  ('19100000-0000-0000-0000-000000000001', '19f00000-0000-0000-0000-000000000001', '19a00000-0000-0000-0000-000000000001', 'Mia', 'mia@x.com', 'member'),
  ('19100000-0000-0000-0000-000000000002', '19f00000-0000-0000-0000-000000000001', '19a00000-0000-0000-0000-000000000002', 'Ned', 'ned@x.com', 'member'),
  ('19100000-0000-0000-0000-000000000003', '19f00000-0000-0000-0000-000000000001', '19a00000-0000-0000-0000-000000000003', 'Cal', 'cal@x.com', 'committee'),
  ('19100000-0000-0000-0000-000000000004', '19f00000-0000-0000-0000-000000000001', '19a00000-0000-0000-0000-000000000004', 'Tess', 'tess@x.com', 'treasurer');

insert into reunions (id, family_id, name, year) values
  ('19200000-0000-0000-0000-000000000001', '19f00000-0000-0000-0000-000000000001', 'R', 2027);
insert into sub_events (id, reunion_id, name, date, cost_per_person) values
  ('19300000-0000-0000-0000-000000000001', '19200000-0000-0000-0000-000000000001', 'Banquet', '2027-08-01', 40);

insert into signups (sub_event_id, member_id, headcount) values
  ('19300000-0000-0000-0000-000000000001', '19100000-0000-0000-0000-000000000001', 2),
  ('19300000-0000-0000-0000-000000000001', '19100000-0000-0000-0000-000000000002', 1);

-- Mia pays by card and is refunded $10; Ned reports Zelle.
do $$
declare r jsonb; v_refund uuid;
begin
  r := create_stripe_payment('19100000-0000-0000-0000-000000000001', '19200000-0000-0000-0000-000000000001',
    array(select id from charges where payer_member_id = '19100000-0000-0000-0000-000000000001'), 200000);
  perform sync_stripe_payment((r ->> 'payment_id')::uuid, 'succeeded', 'pi_19');
  v_refund := create_refund('19100000-0000-0000-0000-000000000004', (r ->> 'payment_id')::uuid, 1000, 'Overpaid');
  perform sync_stripe_refund('pi_19', 're_19', 1000, 'succeeded', v_refund);
  perform create_manual_payment('19100000-0000-0000-0000-000000000002', '19100000-0000-0000-0000-000000000002',
    '19200000-0000-0000-0000-000000000001',
    array(select id from charges where payer_member_id = '19100000-0000-0000-0000-000000000002'), 4000, 'zelle');
end $$;

set role authenticated;

-- ============================================================
-- a member sees only their own money
-- ============================================================
select as_user('19a00000-0000-0000-0000-000000000001', '19f00000-0000-0000-0000-000000000001');
do $$
begin
  perform assert('a member sees their own charge',
    (select count(*) from charges) = 1
    and (select payer_member_id from charges) = '19100000-0000-0000-0000-000000000001');
  perform assert('and only their own payments',
    (select count(*) from payments) = 1
    and not exists (select 1 from payments where payer_member_id <> '19100000-0000-0000-0000-000000000001'));
  perform assert('and their own refund and allocations',
    (select count(*) from refunds) = 1 and (select count(*) from payment_allocations) = 2);
  perform assert('their balance view shows only them',
    (select count(*) from member_reunion_balances) = 1
    and (select paid_cents = 7000 and owed_cents = 8000 from member_reunion_balances));
  perform assert('a member cannot read the audit log',
    (select count(*) from payment_audit_log) = 0);
end $$;

do $$
begin
  perform assert_raises('a member cannot create a charge',
    'insert into charges (reunion_id, payer_member_id, kind, description, quantity, unit_amount_cents)
     values (''19200000-0000-0000-0000-000000000001'', ''19100000-0000-0000-0000-000000000001'', ''adjustment'', ''x'', 1, 0)',
    '42501');
  perform assert_raises('a member cannot lower their charge',
    'update charges set unit_amount_cents = 0', '42501');
  perform assert_raises('a member cannot remove their charge',
    'delete from charges', '42501');
  perform assert_raises('a member cannot record a payment directly',
    'insert into payments (reunion_id, payer_member_id, method, amount_cents, status, created_by)
     values (''19200000-0000-0000-0000-000000000001'', ''19100000-0000-0000-0000-000000000001'', ''cash'', 8000, ''succeeded'',
             ''19100000-0000-0000-0000-000000000001'')',
    '42501');
  perform assert_raises('a member cannot mark a payment succeeded',
    'update payments set status = ''succeeded''', '42501');
  perform assert_raises('a member cannot move money between charges',
    'update payment_allocations set amount_cents = amount_cents', '42501');
  perform assert_raises('a member cannot invent a refund',
    'insert into refunds (payment_id, amount_cents, reason, status) select id, 1, ''x'', ''succeeded'' from payments',
    '42501');
  perform assert_raises('a member cannot write the audit log',
    'insert into payment_audit_log (family_id, actor_type, entity_type, action)
     values (''19f00000-0000-0000-0000-000000000001'', ''member'', ''x'', ''x'')', '42501');
  perform assert_raises('a member cannot call the money functions',
    'select create_manual_payment(''19100000-0000-0000-0000-000000000004'', ''19100000-0000-0000-0000-000000000001'',
       ''19200000-0000-0000-0000-000000000001'', array[]::uuid[], 1, ''cash'')', '42501');
end $$;

-- ============================================================
-- committee sees the family's money but cannot move it
-- ============================================================
select as_user('19a00000-0000-0000-0000-000000000003', '19f00000-0000-0000-0000-000000000001');
do $$
begin
  perform assert('committee sees every charge in the family', (select count(*) from charges) = 2);
  perform assert('and every payment', (select count(*) from payments) = 2);
  perform assert('and everyone''s balance', (select count(*) from member_reunion_balances) = 2);
  perform assert('but not the audit log', (select count(*) from payment_audit_log) = 0);
  perform assert_raises('committee cannot confirm a payment by editing it',
    'update payments set status = ''succeeded'' where status = ''pending_confirmation''', '42501');
  perform assert_raises('committee cannot void a charge',
    'update charges set status = ''void''', '42501');
end $$;

-- ============================================================
-- a treasurer reads the audit log; writes still go through functions
-- ============================================================
select as_user('19a00000-0000-0000-0000-000000000004', '19f00000-0000-0000-0000-000000000001');
do $$
begin
  perform assert('a treasurer sees the family''s money', (select count(*) from payments) = 2);
  perform assert('and the audit log', (select count(*) from payment_audit_log) > 0);
  perform assert_raises('a treasurer still cannot write payments directly',
    'update payments set status = ''succeeded'' where status = ''pending_confirmation''', '42501');
  perform assert_raises('nor rewrite history',
    'delete from payment_audit_log', '42501');
end $$;

reset role;
select as_user(null);

-- ============================================================
-- treasurer counts as committee everywhere committee could go
-- ============================================================
do $$
begin
  perform assert('the committee policies now include treasurer (announcements)',
    exists (select 1 from pg_policies where tablename = 'announcements'
            and coalesce(qual, '') || coalesce(with_check, '') like '%''treasurer''%'));
  perform assert('no policy names committee without treasurer',
    not exists (select 1 from pg_policies
      where coalesce(qual, '') || coalesce(with_check, '') like '%''committee''%'
        and coalesce(qual, '') || coalesce(with_check, '') not like '%''treasurer''%'));
  perform assert('no function names committee without treasurer',
    not exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.prosrc like '%''committee''%' and p.prosrc not like '%''treasurer''%'));
end $$;

\echo ''
\echo '########## ALL PAYMENTS RLS ASSERTIONS PASSED ##########'
