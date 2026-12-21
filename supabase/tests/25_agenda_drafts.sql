\set ON_ERROR_STOP on

-- The agenda as a draft until shared (047): who sees a reunion's events
-- before and after, who may sign up, sharing it once, and an activity on
-- several days. Runs as `authenticated`, like 17, 19 and 24.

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
-- Family A: Mia (member), Cal (committee), Tess (treasurer). Family B: Bob (admin).
-- Reunion A is new, so its agenda is a draft. A2 is shared (the default every
-- reunion that existed before 047 got). A3 is a draft with no events.
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug in ('fam-25a', 'fam-25b');

insert into families (id, name, slug, status) values
  ('25f00000-0000-0000-0000-00000000000a', 'Family 25A', 'fam-25a', 'active'),
  ('25f00000-0000-0000-0000-00000000000b', 'Family 25B', 'fam-25b', 'active');

insert into auth.users (id, email) values
  ('25a00000-0000-0000-0000-000000000001', 'mia@x.com'),
  ('25a00000-0000-0000-0000-000000000003', 'cal@x.com'),
  ('25a00000-0000-0000-0000-000000000004', 'tess@x.com'),
  ('25a00000-0000-0000-0000-000000000006', 'bob@x.com');

insert into members (id, family_id, auth_user_id, name, email, role) values
  ('25100000-0000-0000-0000-000000000001', '25f00000-0000-0000-0000-00000000000a', '25a00000-0000-0000-0000-000000000001', 'Mia', 'mia@x.com', 'member'),
  ('25100000-0000-0000-0000-000000000003', '25f00000-0000-0000-0000-00000000000a', '25a00000-0000-0000-0000-000000000003', 'Cal', 'cal@x.com', 'committee'),
  ('25100000-0000-0000-0000-000000000004', '25f00000-0000-0000-0000-00000000000a', '25a00000-0000-0000-0000-000000000004', 'Tess', 'tess@x.com', 'treasurer'),
  ('25100000-0000-0000-0000-000000000006', '25f00000-0000-0000-0000-00000000000b', '25a00000-0000-0000-0000-000000000006', 'Bob', 'bob@x.com', 'admin');

insert into reunions (id, family_id, name, year, agenda_published_at) values
  ('25200000-0000-0000-0000-00000000000a', '25f00000-0000-0000-0000-00000000000a', 'Reunion A', 2027, null),
  ('25200000-0000-0000-0000-00000000000d', '25f00000-0000-0000-0000-00000000000a', 'Reunion A3', 2029, null);
insert into reunions (id, family_id, name, year) values
  ('25200000-0000-0000-0000-00000000000c', '25f00000-0000-0000-0000-00000000000a', 'Reunion A2', 2028);

insert into sub_events (id, reunion_id, name, date) values
  ('25300000-0000-0000-0000-00000000000a', '25200000-0000-0000-0000-00000000000a', 'Cookout', '2027-07-04'),
  ('25300000-0000-0000-0000-00000000000c', '25200000-0000-0000-0000-00000000000c', 'Picnic', '2028-07-04');

insert into event_deadlines (sub_event_id, label, due_date, amount_type, amount_value) values
  ('25300000-0000-0000-0000-00000000000a', 'Deposit', '2027-05-01', 'percent', 50);

do $$
begin
  perform assert('a reunion created without saying counts as shared, as every existing one does',
    (select agenda_published_at from reunions where id = '25200000-0000-0000-0000-00000000000c') is not null);
end $$;

set role authenticated;

-- ============================================================
-- before the agenda is shared
-- ============================================================
select as_user('25a00000-0000-0000-0000-000000000001', '25f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert('a member does not see a draft agenda''s events',
    not exists (select 1 from sub_events where reunion_id = '25200000-0000-0000-0000-00000000000a'));
  perform assert('but does see a shared one''s',
    exists (select 1 from sub_events where reunion_id = '25200000-0000-0000-0000-00000000000c'));
  perform assert('nor a draft event''s payment deadlines',
    not exists (select 1 from event_deadlines));
  perform assert('and gets no headcounts for the draft',
    (select count(*) from event_headcounts('25200000-0000-0000-0000-00000000000a')) = 0);
  perform assert_raises('a member cannot sign up for a draft event, even knowing its id',
    'insert into signups (sub_event_id, member_id) values (''25300000-0000-0000-0000-00000000000a'', ''25100000-0000-0000-0000-000000000001'')',
    '42501');
  perform assert_raises('a member cannot share the agenda',
    'select * from publish_agenda(''25200000-0000-0000-0000-00000000000a'', ''T'', ''B'')',
    '42501');
end $$;

select as_user('25a00000-0000-0000-0000-000000000004', '25f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert('a treasurer sees the draft events',
    exists (select 1 from sub_events where reunion_id = '25200000-0000-0000-0000-00000000000a'));
  perform assert('and their headcounts',
    (select count(*) from event_headcounts('25200000-0000-0000-0000-00000000000a')) = 1);
end $$;

select as_user('25a00000-0000-0000-0000-000000000003', '25f00000-0000-0000-0000-00000000000a');
insert into sub_events (id, reunion_id, name, date, extra_dates) values
  ('25300000-0000-0000-0000-0000000000a2', '25200000-0000-0000-0000-00000000000a', 'Pool open', '2027-07-03', '{2027-07-04,2027-07-05}');
do $$
begin
  perform assert('the committee adds events to the draft and sees them',
    (select count(*) from sub_events where reunion_id = '25200000-0000-0000-0000-00000000000a') = 2);
  perform assert('an activity can run on further days',
    (select cardinality(extra_dates) from sub_events where id = '25300000-0000-0000-0000-0000000000a2') = 2);
  perform assert_raises('the first day cannot also be listed as a further day',
    'update sub_events set extra_dates = ''{2027-07-03}'' where id = ''25300000-0000-0000-0000-0000000000a2''',
    '23514');
  perform assert_raises('and a further day cannot come before the first',
    'update sub_events set extra_dates = ''{2027-07-02}'' where id = ''25300000-0000-0000-0000-0000000000a2''',
    '23514');
  perform assert_raises('an agenda with no events cannot be shared',
    'select * from publish_agenda(''25200000-0000-0000-0000-00000000000d'', ''T'', ''B'')',
    '23514');
end $$;

-- ============================================================
-- another family
-- ============================================================
select as_user('25a00000-0000-0000-0000-000000000006', '25f00000-0000-0000-0000-00000000000b');
do $$
begin
  perform assert('another family''s admin sees none of A''s events',
    (select count(*) from sub_events) = 0);
  perform assert_raises('and cannot share A''s agenda',
    'select * from publish_agenda(''25200000-0000-0000-0000-00000000000a'', ''T'', ''B'')',
    'P0002');
end $$;

-- ============================================================
-- sharing it
-- ============================================================
select as_user('25a00000-0000-0000-0000-000000000004', '25f00000-0000-0000-0000-00000000000a');
do $$
declare r record;
begin
  select * into r from publish_agenda('25200000-0000-0000-0000-00000000000a', 'The agenda is ready', 'Sign up now.');
  perform assert('a treasurer shares the agenda, and the call says it was the one that did',
    r.newly_published and r.published_at is not null and r.event_count = 2);
  perform assert('sharing posts a pinned notice in the app',
    (select count(*) from announcements
      where reunion_id = '25200000-0000-0000-0000-00000000000a' and pinned) = 1);

  select * into r from publish_agenda('25200000-0000-0000-0000-00000000000a', 'The agenda is ready', 'Sign up now.');
  perform assert('sharing again changes nothing and posts nothing new',
    not r.newly_published
    and (select count(*) from announcements where reunion_id = '25200000-0000-0000-0000-00000000000a') = 1);
end $$;

select as_user('25a00000-0000-0000-0000-000000000001', '25f00000-0000-0000-0000-00000000000a');
insert into signups (sub_event_id, member_id) values
  ('25300000-0000-0000-0000-00000000000a', '25100000-0000-0000-0000-000000000001');
do $$
begin
  perform assert('once shared, the member sees the events',
    (select count(*) from sub_events where reunion_id = '25200000-0000-0000-0000-00000000000a') = 2);
  perform assert('and their deadlines',
    exists (select 1 from event_deadlines));
  perform assert('and can sign up',
    exists (select 1 from signups where member_id = '25100000-0000-0000-0000-000000000001'));
  perform assert('and sees the headcounts',
    (select headcount from event_headcounts('25200000-0000-0000-0000-00000000000a')
      where sub_event_id = '25300000-0000-0000-0000-00000000000a') = 1);
  perform assert('and the notice',
    exists (select 1 from announcements where reunion_id = '25200000-0000-0000-0000-00000000000a'));
  perform assert('a draft reunion of the same family stays hidden',
    agenda_visible('25200000-0000-0000-0000-00000000000d') = false);
end $$;

reset role;
