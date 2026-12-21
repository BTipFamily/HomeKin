-- ============================================================
-- Event ideas: a list to pick from, a vote, and the agenda
-- ============================================================
--
-- While the events are still being chosen, the committee builds a list of
-- things the family could do — a hike, a fish fry, the aquarium — each with a
-- category and a rough price level. Every member votes, one vote per idea,
-- until the committee's closing date. The top few become the agenda: the
-- committee opens the ordinary new-event form filled in from an idea, adds the
-- date and time, and saves. Nothing turns into an event by itself, because an
-- event needs a date (sub_events.date is not null) and only the committee
-- knows it.
--
-- Same shape as the location shortlist (031), with what has changed since:
-- the family wall (037), is_committee_role() so a treasurer counts (040), and
-- counting functions that stay inside the active family.

-- ---- per-reunion voting settings ----
-- On the reunion rather than in a table of their own: there is exactly one of
-- each per reunion and nothing else hangs off them.
alter table reunions
  -- Null means voting is open with no closing date yet.
  add column ideas_voting_closes_at timestamptz,
  -- How many of the most-voted ideas the page calls winners. Ties at the
  -- cut-off all count (src/lib/event-ideas.ts), so this is a floor, not a cap.
  add column ideas_winner_count smallint not null default 5
    check (ideas_winner_count between 1 and 20);

-- ---- ideas ----
create table reunion_ideas (
  id uuid primary key default uuid_generate_v4(),
  reunion_id uuid not null references reunions(id) on delete cascade,
  family_id uuid not null references families(id) on delete cascade,

  title text not null check (length(btrim(title)) > 0 and length(title) <= 120),
  description text check (description is null or length(description) <= 2000),
  category text not null default 'other'
    check (category in ('outdoor', 'food', 'sightseeing', 'kids', 'entertainment', 'other')),
  -- 0 free, 1 $, 2 $$, 3 $$$. A number so it sorts and filters as a range.
  price_level smallint not null default 0 check (price_level between 0 and 3),
  location_name text,
  url text check (url is null or url ~* '^https?://'),

  -- Set when the committee turns the idea into an event, so it shows as on
  -- the agenda and is not added twice. Cleared if that event is deleted.
  promoted_sub_event_id uuid references sub_events(id) on delete set null,

  created_by uuid references members(id) on delete set null,
  created_at timestamptz not null default now()
);

create index reunion_ideas_reunion_idx on reunion_ideas (reunion_id);
create index reunion_ideas_family_idx on reunion_ideas (family_id);
create unique index reunion_ideas_promoted_unique
  on reunion_ideas (promoted_sub_event_id) where promoted_sub_event_id is not null;

create table idea_votes (
  idea_id uuid not null references reunion_ideas(id) on delete cascade,
  member_id uuid not null references members(id) on delete cascade,
  family_id uuid not null references families(id) on delete cascade,
  created_at timestamptz not null default now(),
  -- One vote per person per idea.
  primary key (idea_id, member_id)
);

create index idea_votes_member_idx on idea_votes (member_id);
create index idea_votes_family_idx on idea_votes (family_id);

-- ---- family_id from the parent row ----
create trigger reunion_ideas_family before insert or update on reunion_ideas
  for each row execute function set_family_id('reunions', 'reunion_id');
create trigger idea_votes_family before insert or update on idea_votes
  for each row execute function set_family_id('reunion_ideas', 'idea_id');

-- An idea can only point at an event of its own reunion. The foreign key
-- alone would accept any event id, including one from another family.
create or replace function reunion_ideas_check_promoted()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.promoted_sub_event_id is not null and not exists (
    select 1 from sub_events se
    where se.id = new.promoted_sub_event_id and se.reunion_id = new.reunion_id
  ) then
    raise exception 'That event is not part of this reunion'
      using errcode = 'foreign_key_violation';
  end if;
  return new;
end;
$$;

revoke execute on function reunion_ideas_check_promoted() from public, anon, authenticated;

create trigger reunion_ideas_promoted_check before insert or update on reunion_ideas
  for each row execute function reunion_ideas_check_promoted();

-- ---- is voting open for this idea? ----
-- security definer so the vote policies can read the reunion's closing date
-- whatever the caller's own policies say. Answers false for an idea outside
-- the active family, which is also what keeps a vote there from landing.
create or replace function idea_voting_open(p_idea uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce((
    select r.ideas_voting_closes_at is null or now() < r.ideas_voting_closes_at
    from reunion_ideas i
    join reunions r on r.id = i.reunion_id
    where i.id = p_idea
      and i.family_id = active_family_id()
  ), false);
$$;

revoke execute on function idea_voting_open(uuid) from public, anon;
grant execute on function idea_voting_open(uuid) to authenticated;

-- ---- RLS ----
alter table reunion_ideas enable row level security;
alter table idea_votes enable row level security;

create policy "Family wall: reunion_ideas" on reunion_ideas
  as restrictive for all to authenticated
  using (family_id = (select active_family_id()))
  with check (family_id = (select active_family_id()));

create policy "Family wall: idea_votes" on idea_votes
  as restrictive for all to authenticated
  using (family_id = (select active_family_id()))
  with check (family_id = (select active_family_id()));

create policy "ReunionIdeas: family can view" on reunion_ideas
  for select to authenticated using (true);

-- Only the organizers add, edit and remove ideas. Members vote.
create policy "ReunionIdeas: committee can add" on reunion_ideas
  for insert to authenticated
  with check (is_committee_role(get_my_role()));

create policy "ReunionIdeas: committee can edit" on reunion_ideas
  for update to authenticated
  using (is_committee_role(get_my_role()))
  with check (is_committee_role(get_my_role()));

create policy "ReunionIdeas: committee can remove" on reunion_ideas
  for delete to authenticated
  using (is_committee_role(get_my_role()));

-- Votes are visible to the family: the count is the point.
create policy "IdeaVotes: family can view" on idea_votes
  for select to authenticated using (true);

-- Casting and taking back a vote both stop at the closing date, or the result
-- could still be changed after it was announced.
create policy "IdeaVotes: members vote as themselves while voting is open" on idea_votes
  for insert to authenticated
  with check (member_id = get_my_member_id() and idea_voting_open(idea_id));

create policy "IdeaVotes: members take back their vote while voting is open" on idea_votes
  for delete to authenticated
  using (member_id = get_my_member_id() and idea_voting_open(idea_id));

-- ---- counting ----
create or replace function idea_vote_counts(p_reunion uuid)
returns table (idea_id uuid, votes integer)
language sql
security definer
set search_path = public
stable
as $$
  select i.id, count(v.member_id)::integer
  from reunion_ideas i
  left join idea_votes v on v.idea_id = i.id
  where i.reunion_id = p_reunion
    and i.family_id = active_family_id()
  group by i.id;
$$;

revoke execute on function idea_vote_counts(uuid) from public, anon;
grant execute on function idea_vote_counts(uuid) to authenticated;

-- ---- the committee sets the deadline and the number of winners ----
-- A function rather than a reunions update: the reunions update policy
-- predates the treasurer role, and these two settings are all it may change.
create or replace function set_idea_voting(
  p_reunion uuid,
  p_closes_at timestamptz,
  p_winner_count integer
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not coalesce(is_committee_role(get_my_role()), false) then
    raise exception 'Only the committee can change idea voting'
      using errcode = 'insufficient_privilege';
  end if;

  update reunions
  set ideas_voting_closes_at = p_closes_at,
      ideas_winner_count = p_winner_count
  where id = p_reunion
    and family_id = active_family_id();

  if not found then
    raise exception 'That reunion no longer exists'
      using errcode = 'no_data_found';
  end if;
end;
$$;

revoke execute on function set_idea_voting(uuid, timestamptz, integer) from public, anon;
grant execute on function set_idea_voting(uuid, timestamptz, integer) to authenticated;

-- ---- merge_members ----
-- Two profiles that voted for the same idea are one person voting once.
-- Patched in place, as 040 does, so the family checks 037 added stay.
create or replace function pg_temp.patch_function(p_sig regprocedure, p_find text, p_replace text)
returns void
language plpgsql
as $$
declare
  v_def text := pg_get_functiondef(p_sig);
begin
  if position(p_find in v_def) = 0 then
    raise exception 'patch_function: % does not contain %', p_sig, p_find;
  end if;
  execute replace(v_def, p_find, p_replace);
end $$;

select pg_temp.patch_function('merge_members(uuid,uuid)'::regprocedure,
  '  -- ---- Location votes ---- one person, one vote for a place.',
  '  -- ---- Idea votes ---- one person, one vote for an idea.
  v_fold := merge_dedup_move(''idea_votes'', ''member_id'', array[''idea_id''], p_source, p_target);
  v_report := v_report || jsonb_build_object(
    ''idea_votes_dropped'', v_fold -> ''dropped'',
    ''idea_votes_moved'', v_fold -> ''moved''
  );
  update reunion_ideas set created_by = p_target where created_by = p_source;

  -- ---- Location votes ---- one person, one vote for a place.');
