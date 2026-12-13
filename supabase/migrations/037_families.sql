-- ============================================================
-- 037: Families — one HomeKin, many private family spaces
-- ============================================================
--
-- Until now every row belonged to the one family the app was built for, and
-- most select policies were `using (true)`: any signed-in user saw everything.
-- This migration makes the family the unit of privacy:
--
--   * a `families` table, with the existing data becoming family #1;
--   * `family_id` on every table (children too, so each policy is a one-line
--     check rather than a chain of joins);
--   * a trigger that fills `family_id` from the parent row, so a child can never
--     point at another family's parent and most inserts need no change;
--   * `members` becomes "this login's profile in this family": one login may
--     have a row in several families (your own family and your in-laws');
--   * `active_family_id()`, which says which family the current request is for,
--     taken from the `x-homekin-family` request header and checked against the
--     caller's memberships;
--   * one RESTRICTIVE policy per table, `family_id = active_family_id()`.
--     Restrictive policies are AND-ed with every permissive one, so all the
--     existing policies — role checks included — now mean "…within the active
--     family" without being rewritten one by one.
--
-- Security-definer functions bypass RLS, so each one is fixed by hand below.

-- ============================================================
-- 1. families and platform admins
-- ============================================================

create table families (
  id uuid primary key default uuid_generate_v4(),
  name text not null check (length(trim(name)) > 0),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  status text not null default 'setup'
    check (status in ('setup', 'pending_approval', 'active', 'suspended')),
  cover_photo_path text,
  -- Stripe Connect: the organizer's own account. Payment details live at
  -- Stripe; these flags mirror what account.updated reports.
  stripe_account_id text unique,
  stripe_details_submitted boolean not null default false,
  stripe_charges_enabled boolean not null default false,
  stripe_payouts_enabled boolean not null default false,
  -- Waives the per-reunion fee (early families, and the original family).
  fee_waived boolean not null default false,
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create trigger families_updated_at
  before update on families
  for each row execute function handle_updated_at();

comment on table families is
  'One private family space. Every other table carries family_id and is visible only within the active family.';

-- People who run HomeKin itself (approve families, waive fees). Deliberately
-- separate from a family's own admin role. Written only with the service role.
create table platform_admins (
  auth_user_id uuid primary key references auth.users(id) on delete cascade,
  created_at timestamptz not null default now()
);

alter table platform_admins enable row level security;
-- No policies: nobody reads or writes this through the API.

create or replace function is_platform_admin()
returns boolean
language sql
security definer
stable
set search_path = public
as $$
  select exists (select 1 from platform_admins where auth_user_id = auth.uid())
$$;

revoke execute on function is_platform_admin() from public;
grant execute on function is_platform_admin() to authenticated;

-- ============================================================
-- 2. family #1: everything that exists today
-- ============================================================
--
-- Named generically; the family's admin renames it from the app. Active, with
-- the fee waived. stripe_account_id stays null: until the family connects its
-- own account, card payments keep going to the platform account exactly as
-- before.

insert into families (name, slug, status, fee_waived)
values ('Our Family', 'our-family', 'active', true);

-- ============================================================
-- 3. family_id on every table, backfilled to family #1
-- ============================================================

do $$
declare
  v_family uuid := (select id from families where slug = 'our-family');
  v_table text;
  v_tables text[] := array[
    'members', 'reunions', 'sub_events', 'signups', 'balances', 'announcements',
    'invitations', 'invite_codes', 'surveys', 'survey_responses', 'photos',
    'messages', 'direct_messages', 'relationships', 'reunion_budget_estimates',
    'reunion_timeline_items', 'payments', 'read_receipts', 'event_deadlines',
    'email_sends', 'photo_comments', 'photo_likes', 'households',
    'household_members', 'attendees', 'interest_responses', 'event_price_tiers',
    'interest_date_ranges', 'member_support_needs', 'reunion_locations',
    'location_votes', 'content_reports', 'member_blocks'
  ];
begin
  foreach v_table in array v_tables loop
    execute format('alter table %I add column family_id uuid references families(id) on delete cascade', v_table);
    execute format('update %I set family_id = $1', v_table) using v_family;
    execute format('alter table %I alter column family_id set not null', v_table);
    execute format('create index %I on %I (family_id)', v_table || '_family_idx', v_table);
  end loop;
end $$;

-- webhook_events is platform plumbing written by the Stripe webhook under the
-- service role; it belongs to no family and is left alone.

-- ============================================================
-- 4. members: a profile per family, not per login
-- ============================================================

alter table members drop constraint if exists members_email_key;
alter table members drop constraint if exists members_auth_user_id_key;

create unique index members_family_auth_user_unique
  on members (family_id, auth_user_id) where auth_user_id is not null;

-- Case-sensitive, like the constraint it replaces: 012 deliberately left
-- case-only duplicates for the merge tool rather than failing on real data.
-- The same address can (and will) appear in two families.
create unique index members_family_email_unique on members (family_id, email);

create index members_auth_user_idx on members (auth_user_id) where auth_user_id is not null;

-- ============================================================
-- 5. which family is this request for?
-- ============================================================

/**
 * The family the current request acts in, or null.
 *
 * Read from the `x-homekin-family` request header (PostgREST exposes request
 * headers, lower-cased, as JSON in `request.headers`). A header is honoured only
 * if the caller has a member row in that family — forging it gets you nothing.
 *
 * With no header, a login that belongs to exactly one family gets that family.
 * That keeps the original family working while the database and the app are
 * not yet in step, and covers any client that has not learned to send the
 * header. A login in several families must say which.
 */
create or replace function active_family_id()
returns uuid
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_headers text;
  v_raw text;
  v_family uuid;
begin
  if v_uid is null then
    return null;
  end if;

  v_headers := nullif(current_setting('request.headers', true), '');
  if v_headers is not null then
    v_raw := nullif(v_headers::json ->> 'x-homekin-family', '');
  end if;

  if v_raw is not null then
    begin
      v_family := v_raw::uuid;
    exception when invalid_text_representation then
      return null;
    end;
    if exists (select 1 from members where auth_user_id = v_uid and family_id = v_family) then
      return v_family;
    end if;
    return null;
  end if;

  select (array_agg(family_id))[1] into v_family
  from members
  where auth_user_id = v_uid
  having count(*) = 1;

  return v_family;
end;
$$;

comment on function active_family_id() is
  'The family the current request is for: the x-homekin-family header if the caller belongs to it, else the caller''s only family, else null.';

revoke execute on function active_family_id() from public;
grant execute on function active_family_id() to authenticated;

-- The two helpers every existing policy leans on now answer for the active
-- family. Same signatures, so nothing that calls them changes.
create or replace function get_my_role()
returns text
language sql
security definer
stable
set search_path = public
as $$
  select role from members
  where auth_user_id = auth.uid() and family_id = active_family_id()
$$;

create or replace function get_my_member_id()
returns uuid
language sql
security definer
stable
set search_path = public
as $$
  select id from members
  where auth_user_id = auth.uid() and family_id = active_family_id()
$$;

/**
 * Every family the signed-in login belongs to, for the family switcher.
 * security definer because the members select policy only shows the active
 * family, and the switcher needs all of them.
 */
create or replace function my_families()
returns table (
  family_id uuid,
  name text,
  slug text,
  status text,
  cover_photo_path text,
  member_id uuid,
  role text
)
language sql
security definer
stable
set search_path = public
as $$
  select f.id, f.name, f.slug, f.status, f.cover_photo_path, m.id, m.role
  from members m
  join families f on f.id = m.family_id
  where m.auth_user_id = auth.uid()
  order by f.name
$$;

revoke execute on function my_families() from public;
grant execute on function my_families() to authenticated;

-- ---- families RLS ----
-- Readable by the family's own members. Written only by server code under the
-- service role: the Stripe columns must never be editable from a browser.
alter table families enable row level security;

create policy "Families: members can view their families" on families
  for select to authenticated
  using (id in (select m.family_id from members m where m.auth_user_id = auth.uid()));

-- ============================================================
-- 6. family_id filled from the parent row
-- ============================================================

/**
 * BEFORE INSERT OR UPDATE trigger. Arguments come in pairs: a parent table and
 * the column in this row that points at it, tried in order. The first non-null
 * pointer decides the family.
 *
 * With no parent to go by: the caller's family_id if given; else the active
 * family; else the only family if there is exactly one (server code under the
 * service role written before families existed); else an error. A family_id
 * supplied by the caller must agree with the parent's.
 */
create or replace function set_family_id()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row jsonb := to_jsonb(new);
  v_parent_family uuid;
  v_ref text;
  i integer := 0;
begin
  while i < tg_nargs loop
    v_ref := v_row ->> tg_argv[i + 1];
    if v_ref is not null then
      execute format('select family_id from %I where id = $1', tg_argv[i])
        into v_parent_family using v_ref::uuid;
      exit;
    end if;
    i := i + 2;
  end loop;

  if v_parent_family is not null then
    if new.family_id is not null and new.family_id <> v_parent_family then
      raise exception '% row belongs to a different family than its %', tg_table_name, tg_argv[i]
        using errcode = 'check_violation';
    end if;
    new.family_id := v_parent_family;
    return new;
  end if;

  if new.family_id is null then
    new.family_id := active_family_id();
  end if;

  if new.family_id is null then
    select (array_agg(id))[1] into new.family_id from families having count(*) = 1;
  end if;

  if new.family_id is null then
    raise exception 'family_id is required for %', tg_table_name
      using errcode = 'not_null_violation';
  end if;

  return new;
end;
$$;

revoke execute on function set_family_id() from public;

create trigger members_family before insert or update on members
  for each row execute function set_family_id();
create trigger reunions_family before insert or update on reunions
  for each row execute function set_family_id();
create trigger sub_events_family before insert or update on sub_events
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger signups_family before insert or update on signups
  for each row execute function set_family_id('sub_events', 'sub_event_id');
create trigger balances_family before insert or update on balances
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger announcements_family before insert or update on announcements
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger invitations_family before insert or update on invitations
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger invite_codes_family before insert or update on invite_codes
  for each row execute function set_family_id('reunions', 'reunion_id', 'members', 'created_by');
create trigger surveys_family before insert or update on surveys
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger survey_responses_family before insert or update on survey_responses
  for each row execute function set_family_id('surveys', 'survey_id');
create trigger photos_family before insert or update on photos
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger messages_family before insert or update on messages
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger direct_messages_family before insert or update on direct_messages
  for each row execute function set_family_id('members', 'sender_id', 'members', 'recipient_id');
create trigger relationships_family before insert or update on relationships
  for each row execute function set_family_id('members', 'member_id');
create trigger reunion_budget_estimates_family before insert or update on reunion_budget_estimates
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger reunion_timeline_items_family before insert or update on reunion_timeline_items
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger payments_family before insert or update on payments
  for each row execute function set_family_id('balances', 'balance_id', 'reunions', 'reunion_id');
create trigger read_receipts_family before insert or update on read_receipts
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger event_deadlines_family before insert or update on event_deadlines
  for each row execute function set_family_id('sub_events', 'sub_event_id');
create trigger email_sends_family before insert or update on email_sends
  for each row execute function set_family_id('reunions', 'reunion_id', 'members', 'member_id');
create trigger photo_comments_family before insert or update on photo_comments
  for each row execute function set_family_id('photos', 'photo_id');
create trigger photo_likes_family before insert or update on photo_likes
  for each row execute function set_family_id('photos', 'photo_id');
create trigger households_family before insert or update on households
  for each row execute function set_family_id('members', 'primary_contact_id', 'members', 'created_by');
create trigger household_members_family before insert or update on household_members
  for each row execute function set_family_id('households', 'household_id');
create trigger attendees_family before insert or update on attendees
  for each row execute function set_family_id('signups', 'signup_id');
create trigger interest_responses_family before insert or update on interest_responses
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger event_price_tiers_family before insert or update on event_price_tiers
  for each row execute function set_family_id('sub_events', 'sub_event_id');
create trigger interest_date_ranges_family before insert or update on interest_date_ranges
  for each row execute function set_family_id('interest_responses', 'response_id');
create trigger member_support_needs_family before insert or update on member_support_needs
  for each row execute function set_family_id('members', 'member_id');
create trigger reunion_locations_family before insert or update on reunion_locations
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger location_votes_family before insert or update on location_votes
  for each row execute function set_family_id('reunion_locations', 'location_id');
create trigger content_reports_family before insert or update on content_reports
  for each row execute function set_family_id('reunions', 'reunion_id', 'members', 'reporter_id');
create trigger member_blocks_family before insert or update on member_blocks
  for each row execute function set_family_id('members', 'blocker_id');

-- ============================================================
-- 7. the family wall: one restrictive policy per table
-- ============================================================
--
-- `(select active_family_id())` rather than a bare call so Postgres evaluates
-- it once per statement, not once per row.

do $$
declare
  v_table text;
  v_tables text[] := array[
    'members', 'reunions', 'sub_events', 'signups', 'balances', 'announcements',
    'invitations', 'invite_codes', 'surveys', 'survey_responses', 'photos',
    'messages', 'direct_messages', 'relationships', 'reunion_budget_estimates',
    'reunion_timeline_items', 'payments', 'read_receipts', 'event_deadlines',
    'email_sends', 'photo_comments', 'photo_likes', 'households',
    'household_members', 'attendees', 'interest_responses', 'event_price_tiers',
    'interest_date_ranges', 'member_support_needs', 'reunion_locations',
    'location_votes', 'content_reports', 'member_blocks'
  ];
begin
  foreach v_table in array v_tables loop
    execute format('alter table %I enable row level security', v_table);
    execute format(
      'create policy %I on %I as restrictive for all to authenticated '
      'using (family_id = (select active_family_id())) '
      'with check (family_id = (select active_family_id()))',
      'Family wall: ' || v_table, v_table
    );
  end loop;
end $$;

-- ============================================================
-- 8. storage: files follow their family
-- ============================================================
--
-- Photo paths start with the reunion id (`storagePathFor` in src/lib/media.ts)
-- and profile photo paths with the member id, so the first folder says which
-- family a file belongs to. Nothing has to move.

drop policy if exists "Storage photos: members can view" on storage.objects;
drop policy if exists "Storage photos: members can upload" on storage.objects;
drop policy if exists "Storage photos: uploader or committee/admin can delete" on storage.objects;
drop policy if exists "Storage profile-photos: members can upload" on storage.objects;
drop policy if exists "Storage profile-photos: uploader or committee/admin can delete" on storage.objects;

create or replace function storage_object_family(p_bucket text, p_name text)
returns uuid
language plpgsql
security definer
stable
set search_path = public
as $$
declare
  v_first text := split_part(p_name, '/', 1);
  v_id uuid;
begin
  begin
    v_id := v_first::uuid;
  exception when invalid_text_representation then
    return null;
  end;
  if p_bucket = 'photos' then
    return (select family_id from reunions where id = v_id);
  elsif p_bucket = 'profile-photos' then
    return (select family_id from members where id = v_id);
  end if;
  return null;
end;
$$;

revoke execute on function storage_object_family(text, text) from public;
grant execute on function storage_object_family(text, text) to authenticated;

create policy "Storage photos: family members can view"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'photos'
    and storage_object_family(bucket_id, name) = (select active_family_id())
  );

create policy "Storage photos: family members can upload"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'photos'
    and storage_object_family(bucket_id, name) = (select active_family_id())
  );

create policy "Storage photos: uploader or committee/admin can delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'photos'
    and storage_object_family(bucket_id, name) = (select active_family_id())
    and (owner = auth.uid() or get_my_role() in ('committee', 'admin'))
  );

-- profile-photos stays a public bucket (its select policy is untouched): the
-- paths are unguessable and avatars are shown in emails. Making it private is
-- a tracked follow-up. Uploads and deletes are confined to the family.
create policy "Storage profile-photos: family members can upload"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'profile-photos'
    and storage_object_family(bucket_id, name) = (select active_family_id())
  );

create policy "Storage profile-photos: uploader or committee/admin can delete"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'profile-photos'
    and storage_object_family(bucket_id, name) = (select active_family_id())
    and (owner = auth.uid() or get_my_role() in ('committee', 'admin'))
  );

-- ============================================================
-- 9. security-definer functions
-- ============================================================
--
-- These bypass RLS, so the family wall does not reach them. Two fixes apply
-- across the board:
--
--   * the caller's own row is looked up in the active family. Before, a login
--     in two families would get whichever row came first — an admin of one
--     family could act as admin in the other;
--   * the rows being acted on must be in the active family. A row from another
--     family reads as "no longer exists", which says nothing about it.
--
-- merge_members, delete_member and delete_reunion are long and this repo
-- restates them in full when they change. Rather than copy ~400 lines to alter
-- seven, their current definitions are patched in place, and the patch refuses
-- to apply if the text it expects is missing. ANYONE RESTATING THESE FUNCTIONS
-- LATER MUST KEEP THE `family_id = active_family_id()` CONDITIONS.

create or replace function patch_function_body(p_signature regprocedure, p_find text, p_replace text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_signature);
begin
  if position(p_find in v_def) = 0 then
    raise exception 'patch_function_body: % does not contain the expected text: %', p_signature, p_find;
  end if;
  execute replace(v_def, p_find, p_replace);
end;
$$;

-- ---- merge_members ----
select patch_function_body(
  'merge_members(uuid, uuid)',
  'select role into v_actor_role from members where auth_user_id = auth.uid();',
  'select role into v_actor_role from members where auth_user_id = auth.uid() and family_id = active_family_id();'
);
select patch_function_body(
  'merge_members(uuid, uuid)',
  'select * into v_source from members where id = p_source for update;',
  'select * into v_source from members where id = p_source and family_id = active_family_id() for update;'
);
select patch_function_body(
  'merge_members(uuid, uuid)',
  'select * into v_target from members where id = p_target for update;',
  'select * into v_target from members where id = p_target and family_id = active_family_id() for update;'
);

-- ---- delete_member ----
select patch_function_body(
  'delete_member(uuid)',
  'select * into v_actor from members where auth_user_id = auth.uid();',
  'select * into v_actor from members where auth_user_id = auth.uid() and family_id = active_family_id();'
);
select patch_function_body(
  'delete_member(uuid)',
  'select * into v_target from members where id = p_member for update;',
  'select * into v_target from members where id = p_member and family_id = active_family_id() for update;'
);

-- ---- delete_reunion ----
select patch_function_body(
  'delete_reunion(uuid)',
  'select role into v_actor_role from members where auth_user_id = auth.uid();',
  'select role into v_actor_role from members where auth_user_id = auth.uid() and family_id = active_family_id();'
);
select patch_function_body(
  'delete_reunion(uuid)',
  'select * into v_reunion from reunions where id = p_reunion for update;',
  'select * into v_reunion from reunions where id = p_reunion and family_id = active_family_id() for update;'
);

drop function patch_function_body(regprocedure, text, text);

-- ---- my_unread_counts ----
-- Restated: messages and announcements must be limited to the active family,
-- or another family's chat would count as unread here.
create or replace function my_unread_counts()
returns table (reunion_id uuid, chat_unread bigint, announcements_unread bigint)
language sql
security definer
set search_path = public
stable
as $$
  with me as (
    select id, family_id from members
    where auth_user_id = auth.uid() and family_id = active_family_id()
  ),
  chat as (
    select m.reunion_id, count(*) as unread
    from messages m
    join me on m.family_id = me.family_id
    left join read_receipts r
      on r.member_id = me.id
     and r.channel = 'chat'
     and r.reunion_id = m.reunion_id
     and r.sub_event_id is not distinct from m.sub_event_id
    where m.sender_id is distinct from me.id
      and (r.last_read_at is null or m.created_at > r.last_read_at)
    group by m.reunion_id
  ),
  posts as (
    select a.reunion_id, count(*) as unread
    from announcements a
    join me on a.family_id = me.family_id
    left join read_receipts r
      on r.member_id = me.id
     and r.channel = 'announcements'
     and r.reunion_id = a.reunion_id
     and r.sub_event_id is null
    where a.created_by is distinct from me.id
      and (r.last_read_at is null or a.created_at > r.last_read_at)
    group by a.reunion_id
  )
  select
    coalesce(chat.reunion_id, posts.reunion_id) as reunion_id,
    coalesce(chat.unread, 0) as chat_unread,
    coalesce(posts.unread, 0) as announcements_unread
  from chat
  full outer join posts on posts.reunion_id = chat.reunion_id;
$$;

-- ---- counts that look past the select policy ----
-- Each returns only numbers, but for an id from another family it would still
-- confirm the row exists and how busy it is. Limited to the active family.
create or replace function event_headcount(p_sub_event uuid)
returns integer
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(sum(s.headcount), 0)::integer
  from signups s
  where s.sub_event_id = p_sub_event
    and s.family_id = active_family_id();
$$;

create or replace function event_headcounts(p_reunion uuid)
returns table (sub_event_id uuid, headcount integer)
language sql
security definer
set search_path = public
stable
as $$
  select se.id, coalesce(sum(s.headcount), 0)::integer
  from sub_events se
  left join signups s on s.sub_event_id = se.id
  where se.reunion_id = p_reunion
    and se.family_id = active_family_id()
  group by se.id;
$$;

create or replace function location_vote_counts(p_reunion uuid)
returns table (location_id uuid, votes integer)
language sql
security definer
set search_path = public
stable
as $$
  select l.id, count(v.member_id)::integer
  from reunion_locations l
  left join location_votes v on v.location_id = l.id
  where l.reunion_id = p_reunion
    and l.family_id = active_family_id()
  group by l.id;
$$;

-- ---- delete_my_account ----
-- The opposite of the others: deleting your account removes your profile in
-- every family, because the login itself is deleted next (src/lib/actions/
-- account.ts). The last-admin guard now applies per family.
create or replace function delete_my_account()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_me members%rowtype;
  v_first members%rowtype;
  v_ids uuid[];
  v_family_name text;
  v_report jsonb;
  v_count integer;
begin
  select array_agg(id) into v_ids from members where auth_user_id = auth.uid();
  if v_ids is null then
    raise exception 'You are not signed in, or your login is not linked to a profile'
      using errcode = 'insufficient_privilege';
  end if;

  perform 1 from members where id = any(v_ids) for update;

  -- An admin who is the last one in any of their families must hand over first.
  for v_me in select * from members where id = any(v_ids) and role = 'admin' loop
    if (select count(*) from members where family_id = v_me.family_id and role = 'admin') <= 1 then
      select name into v_family_name from families where id = v_me.family_id;
      raise exception 'You are the only admin of %. Make somebody else an admin there first, then you can delete your account.', v_family_name
        using errcode = 'invalid_parameter_value';
    end if;
  end loop;

  select * into v_first from members
  where id = any(v_ids)
  order by (family_id = active_family_id()) desc nulls last, created_at
  limit 1;

  v_report := jsonb_build_object(
    'deleted_id', v_first.id,
    'deleted_name', v_first.name,
    'deleted_email', v_first.email,
    'had_login', true,
    'auth_user_id', auth.uid(),
    'families', array_length(v_ids, 1),
    'signups', (select count(*) from signups where member_id = any(v_ids)),
    'balances', (select count(*) from balances where member_id = any(v_ids)),
    'amount_owed', coalesce((select sum(amount_owed) from balances where member_id = any(v_ids)), 0),
    'amount_paid', coalesce((select sum(amount_paid) from balances where member_id = any(v_ids)), 0),
    'relationships', (
      select count(*) from relationships
      where member_id = any(v_ids) or related_member_id = any(v_ids)
    ),
    'survey_responses', (select count(*) from survey_responses where member_id = any(v_ids)),
    'invitations', (select count(*) from invitations where member_id = any(v_ids))
  );

  -- photos.tagged_members is a uuid[] with no foreign key (see 013).
  update photos p
  set tagged_members = (
    select coalesce(array_agg(t), '{}') from unnest(p.tagged_members) t where t <> all(v_ids)
  )
  where p.tagged_members && v_ids;
  get diagnostics v_count = row_count;
  v_report := v_report || jsonb_build_object('photos_untagged', v_count);

  delete from members where id = any(v_ids);

  return v_report;
end;
$$;

comment on function delete_my_account() is
  'Permanently deletes the calling login''s profile in every family and everything cascading from them. Refuses if the caller is the last admin of any family.';

revoke execute on function delete_my_account() from public;
grant execute on function delete_my_account() to authenticated;
