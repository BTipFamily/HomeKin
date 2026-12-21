\set ON_ERROR_STOP on

-- The daily limit on AI agenda drafts (048): who may claim one, the limit
-- itself, and that a claim cannot be written or taken back directly. Runs as
-- `authenticated`, like 17, 19, 24 and 25.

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

-- ---- fixture (as superuser) ----
-- Family A: Mia (member), Tess (treasurer). Family B: Bob (admin).
-- A has a draft reunion and a shared one; B has a draft one.
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug in ('fam-26a', 'fam-26b');

insert into families (id, name, slug, status) values
  ('26f00000-0000-0000-0000-00000000000a', 'Family 26A', 'fam-26a', 'active'),
  ('26f00000-0000-0000-0000-00000000000b', 'Family 26B', 'fam-26b', 'active');

insert into auth.users (id, email) values
  ('26a00000-0000-0000-0000-000000000001', 'mia@x.com'),
  ('26a00000-0000-0000-0000-000000000004', 'tess@x.com'),
  ('26a00000-0000-0000-0000-000000000006', 'bob@x.com');

insert into members (id, family_id, auth_user_id, name, email, role) values
  ('26100000-0000-0000-0000-000000000001', '26f00000-0000-0000-0000-00000000000a', '26a00000-0000-0000-0000-000000000001', 'Mia', 'mia@x.com', 'member'),
  ('26100000-0000-0000-0000-000000000004', '26f00000-0000-0000-0000-00000000000a', '26a00000-0000-0000-0000-000000000004', 'Tess', 'tess@x.com', 'treasurer'),
  ('26100000-0000-0000-0000-000000000006', '26f00000-0000-0000-0000-00000000000b', '26a00000-0000-0000-0000-000000000006', 'Bob', 'bob@x.com', 'admin');

insert into reunions (id, family_id, name, year, agenda_published_at) values
  ('26200000-0000-0000-0000-00000000000a', '26f00000-0000-0000-0000-00000000000a', 'Draft A', 2027, null),
  ('26200000-0000-0000-0000-00000000000c', '26f00000-0000-0000-0000-00000000000a', 'Shared A', 2028, now()),
  ('26200000-0000-0000-0000-00000000000b', '26f00000-0000-0000-0000-00000000000b', 'Draft B', 2027, null);

-- Nine recent claims for A, and one from two days ago that no longer counts.
insert into agenda_ai_requests (family_id, requested_by, created_at)
select '26f00000-0000-0000-0000-00000000000a', '26100000-0000-0000-0000-000000000004', now() - interval '1 hour'
from generate_series(1, 9);
insert into agenda_ai_requests (family_id, requested_by, created_at) values
  ('26f00000-0000-0000-0000-00000000000a', '26100000-0000-0000-0000-000000000004', now() - interval '2 days');

set role authenticated;

select as_user('26a00000-0000-0000-0000-000000000001', '26f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert_raises('an ordinary member cannot claim an AI draft',
    'select claim_agenda_ai_request(''26200000-0000-0000-0000-00000000000a'')', '42501');
  perform assert('nor see how many were used',
    (select count(*) from agenda_ai_requests) = 0);
end $$;

select as_user('26a00000-0000-0000-0000-000000000004', '26f00000-0000-0000-0000-00000000000a');
do $$
declare v_touched integer;
begin
  perform assert_raises('no AI draft for an agenda already shared',
    'select claim_agenda_ai_request(''26200000-0000-0000-0000-00000000000c'')', 'P0002');
  perform assert_raises('nor for another family''s reunion',
    'select claim_agenda_ai_request(''26200000-0000-0000-0000-00000000000b'')', 'P0002');
  perform assert('a refused claim uses nothing up',
    (select count(*) from agenda_ai_requests) = 10);

  perform assert('the tenth in 24 hours is allowed, to a treasurer too',
    claim_agenda_ai_request('26200000-0000-0000-0000-00000000000a'));
  perform assert('the eleventh is not',
    not claim_agenda_ai_request('26200000-0000-0000-0000-00000000000a'));
  perform assert('and is not counted',
    (select count(*) from agenda_ai_requests) = 11);
  perform assert('a claim records who made it',
    exists (select 1 from agenda_ai_requests
      where requested_by = '26100000-0000-0000-0000-000000000004' and created_at = now()));

  perform assert_raises('a claim cannot be written directly',
    'insert into agenda_ai_requests (family_id) values (''26f00000-0000-0000-0000-00000000000a'')', '42501');
  delete from agenda_ai_requests;
  get diagnostics v_touched = row_count;
  perform assert('nor deleted to reset the limit', v_touched = 0);
  update agenda_ai_requests set created_at = now() - interval '1 year';
  get diagnostics v_touched = row_count;
  perform assert('nor backdated', v_touched = 0);
end $$;

select as_user('26a00000-0000-0000-0000-000000000006', '26f00000-0000-0000-0000-00000000000b');
do $$
begin
  perform assert('another family sees none of A''s claims',
    (select count(*) from agenda_ai_requests) = 0);
  perform assert('and has its own limit',
    claim_agenda_ai_request('26200000-0000-0000-0000-00000000000b'));
end $$;

reset role;

do $$
begin
  perform assert('signed-out visitors cannot call it',
    not has_function_privilege('anon', 'claim_agenda_ai_request(uuid)', 'execute'));
end $$;
