\set ON_ERROR_STOP on

-- Event ideas and their votes (045): who may add them, one vote per person,
-- the closing date, the family wall, and merging two profiles. Runs as
-- `authenticated`, the way 17 and 19 do. No grants: the shim gives every
-- table Supabase's defaults, so anything refused here is refused by 045.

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
-- Family A: Mia and Max (members; Max is Mia's duplicate profile), Cal
-- (committee), Tess (treasurer), Ada (admin). Family B: Bob (admin).
delete from members;
delete from reunions;
delete from auth.users;
delete from families where slug in ('fam-24a', 'fam-24b');

insert into families (id, name, slug, status) values
  ('24f00000-0000-0000-0000-00000000000a', 'Family 24A', 'fam-24a', 'active'),
  ('24f00000-0000-0000-0000-00000000000b', 'Family 24B', 'fam-24b', 'active');

insert into auth.users (id, email) values
  ('24a00000-0000-0000-0000-000000000001', 'mia@x.com'),
  ('24a00000-0000-0000-0000-000000000002', 'max@x.com'),
  ('24a00000-0000-0000-0000-000000000003', 'cal@x.com'),
  ('24a00000-0000-0000-0000-000000000004', 'tess@x.com'),
  ('24a00000-0000-0000-0000-000000000005', 'ada@x.com'),
  ('24a00000-0000-0000-0000-000000000006', 'bob@x.com');

insert into members (id, family_id, auth_user_id, name, email, role) values
  ('24100000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a', '24a00000-0000-0000-0000-000000000001', 'Mia', 'mia@x.com', 'member'),
  ('24100000-0000-0000-0000-000000000002', '24f00000-0000-0000-0000-00000000000a', '24a00000-0000-0000-0000-000000000002', 'Max', 'max@x.com', 'member'),
  ('24100000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a', '24a00000-0000-0000-0000-000000000003', 'Cal', 'cal@x.com', 'committee'),
  ('24100000-0000-0000-0000-000000000004', '24f00000-0000-0000-0000-00000000000a', '24a00000-0000-0000-0000-000000000004', 'Tess', 'tess@x.com', 'treasurer'),
  ('24100000-0000-0000-0000-000000000005', '24f00000-0000-0000-0000-00000000000a', '24a00000-0000-0000-0000-000000000005', 'Ada', 'ada@x.com', 'admin'),
  ('24100000-0000-0000-0000-000000000006', '24f00000-0000-0000-0000-00000000000b', '24a00000-0000-0000-0000-000000000006', 'Bob', 'bob@x.com', 'admin');

insert into reunions (id, family_id, name, year) values
  ('24200000-0000-0000-0000-00000000000a', '24f00000-0000-0000-0000-00000000000a', 'Reunion A', 2027),
  ('24200000-0000-0000-0000-00000000000c', '24f00000-0000-0000-0000-00000000000a', 'Reunion A2', 2028),
  ('24200000-0000-0000-0000-00000000000b', '24f00000-0000-0000-0000-00000000000b', 'Reunion B', 2027);

insert into sub_events (id, reunion_id, name, date) values
  ('24300000-0000-0000-0000-00000000000a', '24200000-0000-0000-0000-00000000000a', 'Hike', '2027-07-04'),
  ('24300000-0000-0000-0000-00000000000c', '24200000-0000-0000-0000-00000000000c', 'Other reunion''s event', '2028-07-04');

insert into reunion_ideas (id, reunion_id, title, category, price_level) values
  ('24400000-0000-0000-0000-0000000000b1', '24200000-0000-0000-0000-00000000000b', 'B''s secret picnic', 'food', 0);

set role authenticated;

-- ============================================================
-- who may add ideas
-- ============================================================
select as_user('24a00000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert_raises('a member cannot add an idea',
    'insert into reunion_ideas (reunion_id, title) values (''24200000-0000-0000-0000-00000000000a'', ''Zip line'')',
    '42501');
end $$;

select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
insert into reunion_ideas (id, reunion_id, title, category, price_level, created_by) values
  ('24400000-0000-0000-0000-0000000000a1', '24200000-0000-0000-0000-00000000000a', 'Lake hike', 'outdoor', 0, '24100000-0000-0000-0000-000000000003');
do $$
begin
  perform assert('the committee can add an idea, and it lands in its own family',
    (select family_id from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a1')
      = '24f00000-0000-0000-0000-00000000000a');
  perform assert_raises('a price level above 3 is refused',
    'insert into reunion_ideas (reunion_id, title, price_level) values (''24200000-0000-0000-0000-00000000000a'', ''X'', 4)',
    '23514');
  perform assert_raises('an unknown category is refused',
    'insert into reunion_ideas (reunion_id, title, category) values (''24200000-0000-0000-0000-00000000000a'', ''X'', ''nightlife'')',
    '23514');
  perform assert_raises('a blank title is refused',
    'insert into reunion_ideas (reunion_id, title) values (''24200000-0000-0000-0000-00000000000a'', ''  '')',
    '23514');
end $$;

select as_user('24a00000-0000-0000-0000-000000000004', '24f00000-0000-0000-0000-00000000000a');
insert into reunion_ideas (id, reunion_id, title, category, price_level) values
  ('24400000-0000-0000-0000-0000000000a2', '24200000-0000-0000-0000-00000000000a', 'Crab boil', 'food', 2);
do $$
begin
  perform assert('a treasurer counts as committee and can add an idea',
    exists (select 1 from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a2'));
end $$;

-- ============================================================
-- members can read but not change ideas
-- ============================================================
select as_user('24a00000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a');
do $$
declare v_count integer;
begin
  perform assert('a member sees their family''s ideas and no other family''s',
    (select count(*) from reunion_ideas) = 2);

  update reunion_ideas set title = 'Renamed' where id = '24400000-0000-0000-0000-0000000000a1';
  get diagnostics v_count = row_count;
  perform assert('a member cannot edit an idea', v_count = 0);

  delete from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a1';
  get diagnostics v_count = row_count;
  perform assert('a member cannot remove an idea', v_count = 0);
end $$;

-- ============================================================
-- sending the list out opens voting (046)
-- ============================================================
do $$
begin
  perform assert('voting is not open before the list is sent',
    not idea_voting_open('24400000-0000-0000-0000-0000000000a1'));
  perform assert_raises('so a vote before then is refused',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000a1'', ''24100000-0000-0000-0000-000000000001'')',
    '42501');
  perform assert_raises('and a member cannot send the list out',
    'select * from open_idea_voting(''24200000-0000-0000-0000-00000000000a'', ''Vote'', ''Body'')',
    '42501');
end $$;

select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
do $$
declare r record;
begin
  perform assert_raises('a list with no ideas cannot be sent',
    'select * from open_idea_voting(''24200000-0000-0000-0000-00000000000c'', ''Vote'', ''Body'')',
    '23514');

  select * into r from open_idea_voting('24200000-0000-0000-0000-00000000000a', 'Vote on activities', 'Pick yours.');
  perform assert('the committee sends the list out, and the call says it was the one that did',
    r.newly_opened and r.opened_at is not null and r.voters = 'everyone');
  perform assert('sending to everyone posts the notice in the app',
    (select count(*) from announcements where reunion_id = '24200000-0000-0000-0000-00000000000a') = 1);

  select * into r from open_idea_voting('24200000-0000-0000-0000-00000000000a', 'Vote on activities', 'Pick yours.');
  perform assert('sending again changes nothing and posts nothing new',
    not r.newly_opened
    and (select count(*) from announcements where reunion_id = '24200000-0000-0000-0000-00000000000a') = 1);
end $$;

select as_user('24a00000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert('the family sees the notice', exists (
    select 1 from announcements where reunion_id = '24200000-0000-0000-0000-00000000000a'));
end $$;

-- ============================================================
-- one vote per person per idea
-- ============================================================
insert into idea_votes (idea_id, member_id) values
  ('24400000-0000-0000-0000-0000000000a1', '24100000-0000-0000-0000-000000000001'),
  ('24400000-0000-0000-0000-0000000000a2', '24100000-0000-0000-0000-000000000001');
do $$
begin
  perform assert('a member can vote for several ideas',
    (select count(*) from idea_votes where member_id = '24100000-0000-0000-0000-000000000001') = 2);
  perform assert_raises('but only once for each',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000a1'', ''24100000-0000-0000-0000-000000000001'')',
    '23505');
  perform assert_raises('and only as themselves',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000a1'', ''24100000-0000-0000-0000-000000000003'')',
    '42501');
  perform assert_raises('a vote for another family''s idea is refused',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000b1'', ''24100000-0000-0000-0000-000000000001'')',
    '42501');
end $$;

select as_user('24a00000-0000-0000-0000-000000000002', '24f00000-0000-0000-0000-00000000000a');
insert into idea_votes (idea_id, member_id) values
  ('24400000-0000-0000-0000-0000000000a1', '24100000-0000-0000-0000-000000000002');
do $$
begin
  perform assert('idea_vote_counts counts every vote in the reunion',
    (select votes from idea_vote_counts('24200000-0000-0000-0000-00000000000a')
      where idea_id = '24400000-0000-0000-0000-0000000000a1') = 2
    and (select votes from idea_vote_counts('24200000-0000-0000-0000-00000000000a')
      where idea_id = '24400000-0000-0000-0000-0000000000a2') = 1);
end $$;

-- Names are for the committee (049): the count above includes Mia's votes, but
-- Max cannot read whose they are.
do $$
begin
  perform assert('a member reads their own votes and nobody else''s',
    (select count(*) from idea_votes) = 1
    and not exists (select 1 from idea_votes where member_id <> '24100000-0000-0000-0000-000000000002'));
end $$;

select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert('the committee reads who voted for what', (select count(*) from idea_votes) = 3);
end $$;
select as_user('24a00000-0000-0000-0000-000000000004', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert('and so does the treasurer', (select count(*) from idea_votes) = 3);
end $$;
select as_user('24a00000-0000-0000-0000-000000000002', '24f00000-0000-0000-0000-00000000000a');

-- A member can take a vote back while voting is open.
delete from idea_votes where member_id = '24100000-0000-0000-0000-000000000002';
insert into idea_votes (idea_id, member_id) values
  ('24400000-0000-0000-0000-0000000000a1', '24100000-0000-0000-0000-000000000002');
do $$
begin
  perform assert('a vote can be taken back and cast again while voting is open',
    (select count(*) from idea_votes where member_id = '24100000-0000-0000-0000-000000000002') = 1);
end $$;

-- ============================================================
-- the family wall
-- ============================================================
select as_user('24a00000-0000-0000-0000-000000000006', '24f00000-0000-0000-0000-00000000000b');
do $$
declare v_count integer;
begin
  perform assert('another family''s admin sees none of A''s ideas or votes',
    (select count(*) from reunion_ideas) = 1
    and (select count(*) from idea_votes) = 0);
  perform assert('and gets no counts for A''s reunion',
    (select count(*) from idea_vote_counts('24200000-0000-0000-0000-00000000000a')) = 0);
  perform assert_raises('and cannot plant an idea in A''s reunion',
    'insert into reunion_ideas (reunion_id, title) values (''24200000-0000-0000-0000-00000000000a'', ''Planted'')',
    '42501');
  perform assert_raises('or vote on A''s idea',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000a1'', ''24100000-0000-0000-0000-000000000006'')',
    '42501');
  perform assert_raises('or change A''s voting deadline',
    'select set_idea_voting(''24200000-0000-0000-0000-00000000000a'', now(), 3, ''everyone'')',
    'P0002');
  perform assert_raises('or send A''s list out',
    'select * from open_idea_voting(''24200000-0000-0000-0000-00000000000a'', ''X'', ''Y'')',
    'P0002');

  delete from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a1';
  get diagnostics v_count = row_count;
  perform assert('or remove A''s idea', v_count = 0);
end $$;

-- ============================================================
-- promoting an idea to an event
-- ============================================================
select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert_raises('an idea cannot point at another reunion''s event',
    'update reunion_ideas set promoted_sub_event_id = ''24300000-0000-0000-0000-00000000000c''
     where id = ''24400000-0000-0000-0000-0000000000a1''',
    '23503');
end $$;
update reunion_ideas set promoted_sub_event_id = '24300000-0000-0000-0000-00000000000a'
  where id = '24400000-0000-0000-0000-0000000000a1';
do $$
begin
  perform assert('the committee can link an idea to the event it became',
    (select promoted_sub_event_id from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a1')
      = '24300000-0000-0000-0000-00000000000a');
  perform assert_raises('and one event cannot be claimed by two ideas',
    'update reunion_ideas set promoted_sub_event_id = ''24300000-0000-0000-0000-00000000000a''
     where id = ''24400000-0000-0000-0000-0000000000a2''',
    '23505');
end $$;

-- ============================================================
-- the closing date
-- ============================================================
select as_user('24a00000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert_raises('a member cannot set the voting deadline',
    'select set_idea_voting(''24200000-0000-0000-0000-00000000000a'', now(), 3, ''everyone'')',
    '42501');
  perform assert('voting is open while no closing date is set',
    idea_voting_open('24400000-0000-0000-0000-0000000000a1'));
end $$;

select as_user('24a00000-0000-0000-0000-000000000004', '24f00000-0000-0000-0000-00000000000a');
select set_idea_voting('24200000-0000-0000-0000-00000000000a', now() + interval '1 day', 3, 'everyone');
do $$
begin
  perform assert('a treasurer can set the deadline and the number of winners',
    (select ideas_winner_count from reunions where id = '24200000-0000-0000-0000-00000000000a') = 3);
  perform assert('voting stays open before the closing date',
    idea_voting_open('24400000-0000-0000-0000-0000000000a1'));
  perform assert_raises('the number of winners must be between 1 and 20',
    'select set_idea_voting(''24200000-0000-0000-0000-00000000000a'', null, 0, ''everyone'')',
    '23514');
end $$;

select set_idea_voting('24200000-0000-0000-0000-00000000000a', now() - interval '1 minute', 3, 'everyone');

select as_user('24a00000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a');
do $$
declare v_count integer;
begin
  perform assert('voting is closed once the date has passed',
    not idea_voting_open('24400000-0000-0000-0000-0000000000a1'));

  delete from idea_votes where member_id = '24100000-0000-0000-0000-000000000001';
  get diagnostics v_count = row_count;
  perform assert('a vote cannot be taken back after voting closes', v_count = 0);
end $$;

-- Max has not voted for the crab boil yet.
select as_user('24a00000-0000-0000-0000-000000000002', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert_raises('and no new vote can be cast',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000a2'', ''24100000-0000-0000-0000-000000000002'')',
    '42501');
end $$;

-- A deadline on one reunion does not close another. The second reunion also
-- tries the other audience: only the committee votes.
select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
select set_idea_voting('24200000-0000-0000-0000-00000000000c', null, 5, 'committee');
insert into reunion_ideas (id, reunion_id, title) values
  ('24400000-0000-0000-0000-0000000000c1', '24200000-0000-0000-0000-00000000000c', 'Bowling');
do $$
declare r record;
begin
  select * into r from open_idea_voting('24200000-0000-0000-0000-00000000000c', 'Vote', 'Body');
  perform assert('a committee-only list opens without posting a notice to the whole family',
    r.newly_opened and r.voters = 'committee'
    and not exists (select 1 from announcements where reunion_id = '24200000-0000-0000-0000-00000000000c'));
  perform assert('a closed reunion leaves another reunion''s voting open',
    idea_voting_open('24400000-0000-0000-0000-0000000000c1'));
  perform assert_raises('who votes cannot change once voting has opened',
    'select set_idea_voting(''24200000-0000-0000-0000-00000000000c'', null, 5, ''everyone'')',
    '23514');
end $$;
insert into idea_votes (idea_id, member_id) values
  ('24400000-0000-0000-0000-0000000000c1', '24100000-0000-0000-0000-000000000003');
do $$
begin
  perform assert('the committee votes on a committee-only list',
    exists (select 1 from idea_votes where idea_id = '24400000-0000-0000-0000-0000000000c1'));
end $$;

select as_user('24a00000-0000-0000-0000-000000000001', '24f00000-0000-0000-0000-00000000000a');
do $$
begin
  perform assert('a member may not vote on a committee-only list',
    not idea_vote_allowed('24400000-0000-0000-0000-0000000000c1'));
  perform assert_raises('and the database refuses the vote',
    'insert into idea_votes (idea_id, member_id) values (''24400000-0000-0000-0000-0000000000c1'', ''24100000-0000-0000-0000-000000000001'')',
    '42501');
end $$;

-- ============================================================
-- the finalized list
-- ============================================================
do $$
declare v_count integer;
begin
  update reunion_ideas set finalized_at = now() where id = '24400000-0000-0000-0000-0000000000a2';
  get diagnostics v_count = row_count;
  perform assert('a member cannot put an idea on the finalized list', v_count = 0);
end $$;

select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
update reunion_ideas set finalized_at = now() where id = '24400000-0000-0000-0000-0000000000a2';
do $$
begin
  perform assert('the committee can, even after voting closes',
    (select finalized_at from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a2') is not null);
end $$;

-- Reopen for the merge below.
select set_idea_voting('24200000-0000-0000-0000-00000000000a', null, 5, 'everyone');

-- ============================================================
-- deleting the event clears the link
-- ============================================================
reset role;
delete from sub_events where id = '24300000-0000-0000-0000-00000000000a';
do $$
begin
  perform assert('deleting the event puts its idea back on the list',
    (select promoted_sub_event_id from reunion_ideas where id = '24400000-0000-0000-0000-0000000000a1') is null);
end $$;

-- ============================================================
-- merging two profiles keeps one vote per idea
-- ============================================================
-- Mia voted for the hike and the crab boil; Max, her duplicate, for the hike.
set role authenticated;
select as_user('24a00000-0000-0000-0000-000000000005', '24f00000-0000-0000-0000-00000000000a');
do $$
declare r jsonb;
begin
  r := merge_members('24100000-0000-0000-0000-000000000002', '24100000-0000-0000-0000-000000000001');
  perform assert('merge drops the duplicate vote and reports it',
    (r ->> 'idea_votes_dropped')::int = 1 and (r ->> 'idea_votes_moved')::int = 0);
  perform assert('the kept profile keeps one vote for each idea it backed',
    (select count(*) from idea_votes where member_id = '24100000-0000-0000-0000-000000000001') = 2
    and (select count(*) from idea_votes where idea_id = '24400000-0000-0000-0000-0000000000a1') = 1);
end $$;

-- ============================================================
-- removing an idea that has votes takes its votes with it
-- ============================================================
select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
insert into reunion_ideas (id, reunion_id, title) values
  ('24400000-0000-0000-0000-0000000000d1', '24200000-0000-0000-0000-00000000000a', 'Kayaking');
reset role;
insert into idea_votes (idea_id, member_id) values
  ('24400000-0000-0000-0000-0000000000d1', '24100000-0000-0000-0000-000000000001');
set role authenticated;
select as_user('24a00000-0000-0000-0000-000000000003', '24f00000-0000-0000-0000-00000000000a');
delete from reunion_ideas where id = '24400000-0000-0000-0000-0000000000d1';
reset role;
do $$
begin
  perform assert('the committee can remove an idea that has votes, and its votes go with it',
    not exists (select 1 from reunion_ideas where id = '24400000-0000-0000-0000-0000000000d1')
    and not exists (select 1 from idea_votes where idea_id = '24400000-0000-0000-0000-0000000000d1'));
end $$;
