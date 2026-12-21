\set ON_ERROR_STOP on

-- Family isolation (migration 037).
--
-- Two families, A and B, and three logins:
--   a  — admin of A only. An admin, so the committee/admin policies are
--        exercised: a role check alone must not reach another family.
--   ab — admin of A and a plain member of B (the in-law case). Being admin in
--        one family must not make them admin in the other.
--   b  — admin of B.
--
-- The rest of the suite runs as the superuser, which bypasses RLS. This file
-- switches to the `authenticated` role, the way PostgREST does, and sets the
-- JWT subject and request headers the way a real request would.

create or replace function assert(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok then raise notice 'PASS  %', label;
  else raise exception 'FAIL  %', label; end if;
end $$;

-- Impersonate a login, optionally naming the family in the request header.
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

-- Public tables carry Supabase's default grants (see the shim); storage is ours to open.
grant usage on schema storage to authenticated;
grant select, insert, update, delete on all tables in schema storage to authenticated;
alter table storage.objects enable row level security;

-- ---- fixture (as superuser) ----
delete from families where slug in ('fam-a', 'fam-b');
delete from members;
delete from reunions;
delete from storage.objects;
delete from auth.users;

insert into families (id, name, slug, status) values
  ('17f00000-0000-0000-0000-00000000000a', 'Family A', 'fam-a', 'active'),
  ('17f00000-0000-0000-0000-00000000000b', 'Family B', 'fam-b', 'active');

insert into auth.users (id, email) values
  ('17a00000-0000-0000-0000-0000000000a1', 'a@x.com'),
  ('17a00000-0000-0000-0000-0000000000ab', 'ab@x.com'),
  ('17a00000-0000-0000-0000-0000000000b1', 'b@x.com');

insert into members (id, family_id, auth_user_id, name, email, role) values
  ('17100000-0000-0000-0000-0000000000a1', '17f00000-0000-0000-0000-00000000000a', '17a00000-0000-0000-0000-0000000000a1', 'A Admin', 'a@x.com', 'admin'),
  ('17100000-0000-0000-0000-0000000000a2', '17f00000-0000-0000-0000-00000000000a', '17a00000-0000-0000-0000-0000000000ab', 'AB in A', 'ab@x.com', 'admin'),
  ('17100000-0000-0000-0000-0000000000a3', '17f00000-0000-0000-0000-00000000000a', null, 'A Proxy', 'aproxy@x.com', 'member'),
  ('17100000-0000-0000-0000-0000000000b1', '17f00000-0000-0000-0000-00000000000b', '17a00000-0000-0000-0000-0000000000b1', 'B Admin', 'b@x.com', 'admin'),
  ('17100000-0000-0000-0000-0000000000b2', '17f00000-0000-0000-0000-00000000000b', '17a00000-0000-0000-0000-0000000000ab', 'AB in B', 'ab@x.com', 'member'),
  ('17100000-0000-0000-0000-0000000000b3', '17f00000-0000-0000-0000-00000000000b', null, 'B Proxy', 'bproxy@x.com', 'member');

insert into reunions (id, family_id, name, year) values
  ('17200000-0000-0000-0000-00000000000a', '17f00000-0000-0000-0000-00000000000a', 'Reunion A', 2027),
  ('17200000-0000-0000-0000-00000000000b', '17f00000-0000-0000-0000-00000000000b', 'Reunion B', 2027);

-- Children get family_id from the trigger: none is given here on purpose.
insert into sub_events (id, reunion_id, name, date) values
  ('17300000-0000-0000-0000-00000000000a', '17200000-0000-0000-0000-00000000000a', 'Picnic A', '2027-07-04'),
  ('17300000-0000-0000-0000-00000000000b', '17200000-0000-0000-0000-00000000000b', 'Picnic B', '2027-07-04');

insert into signups (sub_event_id, member_id, headcount) values
  ('17300000-0000-0000-0000-00000000000a', '17100000-0000-0000-0000-0000000000a1', 2),
  ('17300000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000b1', 5);

select test_pay(test_charge('17100000-0000-0000-0000-0000000000a1', '17200000-0000-0000-0000-00000000000a', null, 5000, 1, 'general_fund'), 5000);
select test_pay(test_charge('17100000-0000-0000-0000-0000000000b1', '17200000-0000-0000-0000-00000000000b', null, 7500, 1, 'general_fund'), 7500);
select payment_audit(family_id, null, 'system', 'payment', id, 'test') from payments;

insert into announcements (reunion_id, title, body) values
  ('17200000-0000-0000-0000-00000000000a', 'Hello A', 'a'),
  ('17200000-0000-0000-0000-00000000000b', 'Hello B', 'b');

insert into messages (reunion_id, sender_id, body) values
  ('17200000-0000-0000-0000-00000000000a', '17100000-0000-0000-0000-0000000000a3', 'chat A'),
  ('17200000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000b3', 'chat B');

insert into photos (reunion_id, uploaded_by, storage_path) values
  ('17200000-0000-0000-0000-00000000000a', '17100000-0000-0000-0000-0000000000a1', '17200000-0000-0000-0000-00000000000a/a.jpg'),
  ('17200000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000b1', '17200000-0000-0000-0000-00000000000b/b.jpg');

insert into relationships (member_id, related_member_id, relationship_type, parent_child_kind) values
  ('17100000-0000-0000-0000-0000000000a1', '17100000-0000-0000-0000-0000000000a3', 'parent_child', 'biological'),
  ('17100000-0000-0000-0000-0000000000b1', '17100000-0000-0000-0000-0000000000b3', 'parent_child', 'biological');

insert into invite_codes (reunion_id, created_by) values
  ('17200000-0000-0000-0000-00000000000a', '17100000-0000-0000-0000-0000000000a1'),
  ('17200000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000b1');

insert into reunion_ideas (id, reunion_id, title) values
  ('17400000-0000-0000-0000-00000000000a', '17200000-0000-0000-0000-00000000000a', 'Hike A'),
  ('17400000-0000-0000-0000-00000000000b', '17200000-0000-0000-0000-00000000000b', 'Hike B');
insert into idea_votes (idea_id, member_id) values
  ('17400000-0000-0000-0000-00000000000a', '17100000-0000-0000-0000-0000000000a1'),
  ('17400000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000b1');

insert into agenda_ai_requests (family_id, requested_by) values
  ('17f00000-0000-0000-0000-00000000000a', '17100000-0000-0000-0000-0000000000a1'),
  ('17f00000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000b1');

insert into storage.objects (bucket_id, name, owner) values
  ('photos', '17200000-0000-0000-0000-00000000000a/a.jpg', '17a00000-0000-0000-0000-0000000000a1'),
  ('photos', '17200000-0000-0000-0000-00000000000b/b.jpg', '17a00000-0000-0000-0000-0000000000b1');

-- ---- the trigger keeps children with their parent ----
do $$
begin
  perform assert('a child takes its family from its parent',
    (select family_id from sub_events where id = '17300000-0000-0000-0000-00000000000b')
      = '17f00000-0000-0000-0000-00000000000b');

  begin
    insert into sub_events (reunion_id, family_id, name, date)
    values ('17200000-0000-0000-0000-00000000000b', '17f00000-0000-0000-0000-00000000000a', 'Smuggled', '2027-01-01');
    perform assert('a child cannot claim a family other than its parent''s', false);
  exception when check_violation then
    perform assert('a child cannot claim a family other than its parent''s', true);
  end;

  begin
    insert into reunions (name, year) values ('No family', 2027);
    perform assert('a root row with no family and several families to choose from is refused', false);
  exception when not_null_violation then
    perform assert('a root row with no family and several families to choose from is refused', true);
  end;

  -- The same address in two families is allowed; twice in one is not.
  begin
    insert into members (family_id, name, email) values ('17f00000-0000-0000-0000-00000000000a', 'Dup', 'aproxy@x.com');
    perform assert('one address, one profile per family', false);
  exception when unique_violation then
    perform assert('one address, one profile per family', true);
  end;
end $$;

-- ============================================================
-- a, header = A: sees all of A, none of B
-- ============================================================
select as_user('17a00000-0000-0000-0000-0000000000a1', '17f00000-0000-0000-0000-00000000000a');
set role authenticated;

do $$
declare
  v_table text;
  v_foreign integer;
  v_own integer;
  v_seen_own text[] := '{}';
begin
  foreach v_table in array array[
    'members', 'reunions', 'sub_events', 'signups', 'charges', 'announcements',
    'invitations', 'invite_codes', 'surveys', 'survey_responses', 'photos',
    'messages', 'direct_messages', 'relationships', 'reunion_budget_estimates',
    'reunion_timeline_items', 'payments', 'payment_allocations', 'refunds',
    'payment_audit_log', 'read_receipts', 'event_deadlines',
    'email_sends', 'photo_comments', 'photo_likes', 'households',
    'household_members', 'attendees', 'interest_responses', 'event_price_tiers',
    'interest_date_ranges', 'member_support_needs', 'reunion_locations',
    'location_votes', 'content_reports', 'member_blocks', 'reunion_ideas',
    'idea_votes', 'agenda_ai_requests'
  ] loop
    execute format('select count(*) from %I where family_id <> %L', v_table, '17f00000-0000-0000-0000-00000000000a')
      into v_foreign;
    if v_foreign <> 0 then
      perform assert(format('%s: no rows from another family', v_table), false);
    end if;
    execute format('select count(*) from %I where family_id = %L', v_table, '17f00000-0000-0000-0000-00000000000a')
      into v_own;
    if v_own > 0 then v_seen_own := v_seen_own || v_table; end if;
  end loop;
  perform assert('every table: an admin of A sees no row of B', true);

  -- Guards against a vacuous pass (e.g. missing grants hiding everything).
  perform assert('and does see A''s own rows (' || array_to_string(v_seen_own, ', ') || ')',
    v_seen_own @> array['members', 'reunions', 'sub_events', 'signups', 'charges',
                        'payments', 'payment_allocations', 'payment_audit_log',
                        'announcements', 'photos', 'messages', 'relationships', 'invite_codes',
                        'reunion_ideas', 'idea_votes', 'agenda_ai_requests']);

  perform assert('get_my_role() answers for the active family',
    get_my_role() = 'admin');
end $$;

-- writes into B are refused
do $$
declare v_count integer;
begin
  begin
    insert into reunions (family_id, name, year) values ('17f00000-0000-0000-0000-00000000000b', 'Planted', 2027);
    perform assert('cannot create a row in another family', false);
  exception when others then
    perform assert('cannot create a row in another family', true);
  end;

  begin
    insert into sub_events (reunion_id, name, date)
    values ('17200000-0000-0000-0000-00000000000b', 'Planted', '2027-01-01');
    perform assert('cannot add a child under another family''s parent', false);
  exception when others then
    perform assert('cannot add a child under another family''s parent', true);
  end;

  update reunions set name = 'Hijacked' where id = '17200000-0000-0000-0000-00000000000b';
  get diagnostics v_count = row_count;
  perform assert('cannot update another family''s rows', v_count = 0);

  update members set role = 'member' where id = '17100000-0000-0000-0000-0000000000b1';
  get diagnostics v_count = row_count;
  perform assert('committee/admin powers stop at the family wall', v_count = 0);

  delete from announcements where family_id = '17f00000-0000-0000-0000-00000000000b';
  get diagnostics v_count = row_count;
  perform assert('cannot delete another family''s rows', v_count = 0);

  begin
    update reunions set family_id = '17f00000-0000-0000-0000-00000000000b'
    where id = '17200000-0000-0000-0000-00000000000a';
    perform assert('cannot move a row into another family', false);
  exception when others then
    perform assert('cannot move a row into another family', true);
  end;
end $$;

-- security-definer functions
do $$
begin
  begin
    perform merge_members('17100000-0000-0000-0000-0000000000b3', '17100000-0000-0000-0000-0000000000b1');
    perform assert('merge_members refuses another family''s members', false);
  exception when no_data_found then
    perform assert('merge_members refuses another family''s members', true);
  end;

  begin
    perform delete_member('17100000-0000-0000-0000-0000000000b3');
    perform assert('delete_member refuses another family''s member', false);
  exception when no_data_found then
    perform assert('delete_member refuses another family''s member', true);
  end;

  begin
    perform delete_reunion('17200000-0000-0000-0000-00000000000b');
    perform assert('delete_reunion refuses another family''s reunion', false);
  exception when no_data_found then
    perform assert('delete_reunion refuses another family''s reunion', true);
  end;

  perform assert('event_headcounts tells nothing about another family''s reunion',
    not exists (select 1 from event_headcounts('17200000-0000-0000-0000-00000000000b')));
  perform assert('event_headcount reads 0 for another family''s event',
    event_headcount('17300000-0000-0000-0000-00000000000b') = 0);
  perform assert('event_headcount still counts the family''s own event',
    event_headcount('17300000-0000-0000-0000-00000000000a') = 2);

  perform assert('unread counts cover only the active family',
    (select array_agg(reunion_id) from my_unread_counts())
      = array['17200000-0000-0000-0000-00000000000a'::uuid]);

  perform assert('my_families lists only the caller''s families',
    (select array_agg(slug) from my_families()) = array['fam-a']);
end $$;

-- storage
do $$
begin
  perform assert('storage: sees the family''s own photo files only',
    (select array_agg(name) from storage.objects where bucket_id = 'photos')
      = array['17200000-0000-0000-0000-00000000000a/a.jpg']);

  begin
    insert into storage.objects (bucket_id, name, owner)
    values ('photos', '17200000-0000-0000-0000-00000000000b/planted.jpg', '17a00000-0000-0000-0000-0000000000a1');
    perform assert('storage: cannot upload into another family''s reunion', false);
  exception when others then
    perform assert('storage: cannot upload into another family''s reunion', true);
  end;

  insert into storage.objects (bucket_id, name, owner)
  values ('photos', '17200000-0000-0000-0000-00000000000a/ok.jpg', '17a00000-0000-0000-0000-0000000000a1');
  perform assert('storage: can upload into the family''s own reunion', true);
end $$;

reset role;

-- ============================================================
-- every reference must stay in one family (checked as superuser, the way the
-- service-role client writes, so only the trigger stands in the way)
-- ============================================================
do $$
begin
  begin
    insert into direct_messages (sender_id, recipient_id, body)
    values ('17100000-0000-0000-0000-0000000000a1', '17100000-0000-0000-0000-0000000000b1', 'across');
    perform assert('a direct message cannot name a member of another family', false);
  exception when check_violation then
    perform assert('a direct message cannot name a member of another family', true);
  end;

  begin
    insert into relationships (member_id, related_member_id, relationship_type, parent_child_kind)
    values ('17100000-0000-0000-0000-0000000000a1', '17100000-0000-0000-0000-0000000000b3',
            'parent_child', 'biological');
    perform assert('a relationship cannot reach into another family', false);
  exception when check_violation then
    perform assert('a relationship cannot reach into another family', true);
  end;

  begin
    insert into signups (sub_event_id, member_id, headcount)
    values ('17300000-0000-0000-0000-00000000000b', '17100000-0000-0000-0000-0000000000a1', 1);
    perform assert('a member cannot sign up for another family''s event', false);
  exception when check_violation then
    perform assert('a member cannot sign up for another family''s event', true);
  end;

  begin
    perform test_charge('17100000-0000-0000-0000-0000000000a1', '17200000-0000-0000-0000-00000000000b', null, 100, 1, 'general_fund');
    perform assert('a charge cannot pair a member with another family''s reunion', false);
  exception when check_violation then
    perform assert('a charge cannot pair a member with another family''s reunion', true);
  end;

  begin
    update relationships set related_member_id = '17100000-0000-0000-0000-0000000000b3'
    where member_id = '17100000-0000-0000-0000-0000000000a1';
    perform assert('an update cannot repoint a reference into another family', false);
  exception when check_violation then
    perform assert('an update cannot repoint a reference into another family', true);
  end;

  insert into direct_messages (sender_id, recipient_id, body)
  values ('17100000-0000-0000-0000-0000000000a1', '17100000-0000-0000-0000-0000000000a3', 'within');
  perform assert('references within one family still work', true);
end $$;

-- ============================================================
-- invite codes: no one signed out can list them
-- ============================================================
grant usage on schema public to anon;
grant select on invite_codes to anon;
set role anon;
do $$
declare v_count integer;
begin
  select count(*) into v_count from invite_codes;
  perform assert('signed out, no invite code is readable', v_count = 0);
end $$;
reset role;

do $$
declare v_code text;
begin
  select code into v_code from invite_codes
  where reunion_id = '17200000-0000-0000-0000-00000000000b';
  set local role anon;
  perform assert('check_invite_code answers for one exact code',
    check_invite_code(lower(v_code)) = 'valid');
  perform assert('check_invite_code says invalid for an unknown code',
    check_invite_code('NOPE0000') = 'invalid');
  reset role;
end $$;
reset role;

-- A family still in setup admits nobody: its code says not_open, and says
-- valid again once the family is active.
do $$
declare v_code text;
begin
  insert into families (id, name, slug, status, created_by) values
    ('17f00000-0000-0000-0000-00000000000c', 'Family C', 'fam-c', 'setup',
     '17a00000-0000-0000-0000-0000000000b1');
  insert into members (id, family_id, auth_user_id, name, email, role) values
    ('17100000-0000-0000-0000-0000000000c1', '17f00000-0000-0000-0000-00000000000c',
     '17a00000-0000-0000-0000-0000000000b1', 'C Organizer', 'b@x.com', 'admin');
  insert into invite_codes (created_by) values ('17100000-0000-0000-0000-0000000000c1')
    returning code into v_code;

  perform assert('a code for a family still in setup says not_open',
    check_invite_code(v_code) = 'not_open');

  update families set status = 'active' where id = '17f00000-0000-0000-0000-00000000000c';
  perform assert('the same code works once the family is active',
    check_invite_code(v_code) = 'valid');

  begin
    insert into families (name, slug, status, created_by) values
      ('Family C2', 'fam-c2', 'setup', '17a00000-0000-0000-0000-0000000000b1');
    update families set status = 'setup' where id = '17f00000-0000-0000-0000-00000000000c';
    perform assert('one organizer cannot have two families in setup', false);
  exception when unique_violation then
    perform assert('one organizer cannot have two families in setup', true);
  end;

  delete from families where id = '17f00000-0000-0000-0000-00000000000c';
  delete from families where slug = 'fam-c2';
end $$;

-- ============================================================
-- a, forged header = B: sees nothing
-- ============================================================
select as_user('17a00000-0000-0000-0000-0000000000a1', '17f00000-0000-0000-0000-00000000000b');
set role authenticated;
do $$
begin
  perform assert('a forged family header grants nothing',
    active_family_id() is null
    and (select count(*) from reunions) = 0
    and (select count(*) from members) = 0);
end $$;
reset role;

-- a, no header: falls back to their only family
select as_user('17a00000-0000-0000-0000-0000000000a1', null);
set role authenticated;
do $$
begin
  perform assert('no header: a login in one family lands in it',
    active_family_id() = '17f00000-0000-0000-0000-00000000000a'
    and (select array_agg(name) from reunions) = array['Reunion A']);
end $$;
reset role;

-- ============================================================
-- ab: two families, one at a time
-- ============================================================
select as_user('17a00000-0000-0000-0000-0000000000ab', null);
set role authenticated;
do $$
begin
  perform assert('no header: a login in two families sees neither',
    active_family_id() is null and (select count(*) from reunions) = 0);
  perform assert('my_families lists both of ab''s families',
    (select array_agg(slug order by slug) from my_families()) = array['fam-a', 'fam-b']);
end $$;
reset role;

select as_user('17a00000-0000-0000-0000-0000000000ab', '17f00000-0000-0000-0000-00000000000a');
set role authenticated;
do $$
begin
  perform assert('ab with A active: sees A only, as admin',
    (select array_agg(name) from reunions) = array['Reunion A'] and get_my_role() = 'admin');
end $$;
reset role;

select as_user('17a00000-0000-0000-0000-0000000000ab', '17f00000-0000-0000-0000-00000000000b');
set role authenticated;
do $$
declare v_count integer;
begin
  perform assert('ab with B active: sees B only, as a plain member',
    (select array_agg(name) from reunions) = array['Reunion B'] and get_my_role() = 'member');

  update reunions set name = 'Renamed by an in-law' where id = '17200000-0000-0000-0000-00000000000b';
  get diagnostics v_count = row_count;
  perform assert('admin in A does not make ab admin in B', v_count = 0);

  begin
    perform merge_members('17100000-0000-0000-0000-0000000000b3', '17100000-0000-0000-0000-0000000000b1');
    perform assert('merge_members checks the role in the active family', false);
  exception when insufficient_privilege then
    perform assert('merge_members checks the role in the active family', true);
  end;

  perform assert('a plain member in B sees no one else''s signups',
    (select count(*) from signups) = 0);
end $$;

-- delete_my_account removes ab from every family
do $$
declare v_report jsonb;
begin
  v_report := delete_my_account();
  perform assert('delete_my_account reports both families', (v_report ->> 'families')::int = 2);
end $$;
reset role;

do $$
begin
  perform assert('delete_my_account removed every profile of that login',
    not exists (select 1 from members where auth_user_id = '17a00000-0000-0000-0000-0000000000ab'));
  perform assert('and left everyone else alone',
    (select count(*) from members where family_id in
      ('17f00000-0000-0000-0000-00000000000a', '17f00000-0000-0000-0000-00000000000b')) = 4);
end $$;

-- the last admin of a family cannot delete their account
select as_user('17a00000-0000-0000-0000-0000000000b1', null);
set role authenticated;
do $$
begin
  begin
    perform delete_my_account();
    perform assert('the last admin of a family must hand over first', false);
  exception when invalid_parameter_value then
    perform assert('the last admin of a family must hand over first', true);
  end;
end $$;
reset role;

select as_user(null, null);
