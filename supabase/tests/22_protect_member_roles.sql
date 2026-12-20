\set ON_ERROR_STOP on

-- Roles and logins cannot be changed through the API (migration 043).
--
-- Runs as `authenticated` and `anon`, the way PostgREST does: the superuser
-- bypasses both RLS and the trigger under test.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

-- True when the statement is refused for want of permission. Any other error is
-- a broken test, so it is let through.
create or replace function refused(p_sql text) returns boolean language plpgsql as $$
begin
  execute p_sql;
  return false;
exception when insufficient_privilege then
  return true;
end $$;

-- ---- fixture (as superuser) ----
delete from families where slug = 'fam-22';
delete from members;
delete from auth.users;

insert into families (id, name, slug, status) values
  ('22f00000-0000-0000-0000-000000000001', 'Family 22', 'fam-22', 'active');
insert into auth.users (id, email) values
  ('22a00000-0000-0000-0000-000000000001', 'admin22@x.com'),
  ('22a00000-0000-0000-0000-000000000002', 'committee22@x.com'),
  ('22a00000-0000-0000-0000-000000000003', 'member22@x.com');
insert into members (id, family_id, auth_user_id, name, email, role, created_by_proxy) values
  ('22100000-0000-0000-0000-000000000001', '22f00000-0000-0000-0000-000000000001', '22a00000-0000-0000-0000-000000000001', 'Admin', 'admin22@x.com', 'admin', false),
  ('22100000-0000-0000-0000-000000000002', '22f00000-0000-0000-0000-000000000001', '22a00000-0000-0000-0000-000000000002', 'Committee', 'committee22@x.com', 'committee', false),
  ('22100000-0000-0000-0000-000000000003', '22f00000-0000-0000-0000-000000000001', '22a00000-0000-0000-0000-000000000003', 'Member', 'member22@x.com', 'member', false),
  ('22100000-0000-0000-0000-000000000004', '22f00000-0000-0000-0000-000000000001', null, 'Duplicate', 'dup22@x.com', 'member', true);

select set_config('request.headers', '', false);

-- ---- an ordinary member ----
select set_config('request.jwt.claim.sub', '22a00000-0000-0000-0000-000000000003', false);
set role authenticated;
select assert('a member cannot make themselves admin',
  refused($q$update members set role = 'admin' where id = '22100000-0000-0000-0000-000000000003'$q$));
select assert('a member cannot hand their profile to another login',
  refused($q$update members set auth_user_id = null where id = '22100000-0000-0000-0000-000000000003'$q$));
select assert('a member cannot call the merge helper',
  refused($q$select merge_dedup_move('members', 'auth_user_id', array['id'],
    '22a00000-0000-0000-0000-000000000001', '22a00000-0000-0000-0000-000000000003')$q$));
update members set phone = '555-0122', bio = 'Hello'
  where id = '22100000-0000-0000-0000-000000000003';
select assert('a member can still edit their own details',
  (select phone = '555-0122' and bio = 'Hello' and role = 'member' from members
    where id = '22100000-0000-0000-0000-000000000003'));
reset role;

-- ---- the committee ----
select set_config('request.jwt.claim.sub', '22a00000-0000-0000-0000-000000000002', false);
set role authenticated;
select assert('the committee cannot promote themselves',
  refused($q$update members set role = 'admin' where id = '22100000-0000-0000-0000-000000000002'$q$));
select assert('the committee cannot demote an admin',
  refused($q$update members set role = 'member' where id = '22100000-0000-0000-0000-000000000001'$q$));
select assert('the committee cannot detach an admin from their login',
  refused($q$update members set auth_user_id = null where id = '22100000-0000-0000-0000-000000000001'$q$));
update members set family_branch = 'North' where id = '22100000-0000-0000-0000-000000000003';
select assert('the committee can still edit a member''s details',
  (select family_branch = 'North' from members where id = '22100000-0000-0000-0000-000000000003'));
reset role;

-- ---- signed out ----
select set_config('request.jwt.claim.sub', '', false);
set role anon;
select assert('a signed-out visitor cannot call the merge helper',
  refused($q$select merge_dedup_move('members', 'auth_user_id', array['id'],
    '22a00000-0000-0000-0000-000000000001', '22a00000-0000-0000-0000-000000000003')$q$));
reset role;

-- ---- an admin ----
select set_config('request.jwt.claim.sub', '22a00000-0000-0000-0000-000000000001', false);
set role authenticated;
select assert('a profile cannot be added with a role already on it',
  refused($q$insert into members (name, email, role, created_by_proxy)
    values ('Instant Admin', 'instant22@x.com', 'admin', true)$q$));
insert into members (name, email, created_by_proxy) values ('Cousin', 'cousin22@x.com', true);
select assert('an admin can still add a member profile',
  exists (select 1 from members where email = 'cousin22@x.com' and role = 'member'));
select merge_members('22100000-0000-0000-0000-000000000004', '22100000-0000-0000-0000-000000000003');
select assert('an admin can still merge duplicate profiles',
  not exists (select 1 from members where id = '22100000-0000-0000-0000-000000000004'));
reset role;

-- ---- server code ----
-- The app changes roles with the service role, after checking for an admin. In
-- Supabase that role bypasses RLS; the test role does not, so give it that here.
alter role service_role bypassrls;
set role service_role;
update members set role = 'committee' where id = '22100000-0000-0000-0000-000000000003';
select assert('the app can still change a role',
  (select role = 'committee' from members where id = '22100000-0000-0000-0000-000000000003'));
reset role;

-- Closing a login clears auth_user_id through the foreign key, if that is how
-- it is set up; either way it must not be blocked by the trigger.
delete from auth.users where id = '22a00000-0000-0000-0000-000000000002';
select assert('a login can still be removed',
  not exists (select 1 from members where auth_user_id = '22a00000-0000-0000-0000-000000000002'));

select set_config('request.jwt.claim.sub', '', false);

\echo
\echo '########## ALL MEMBER ROLE PROTECTION ASSERTIONS PASSED ##########'
