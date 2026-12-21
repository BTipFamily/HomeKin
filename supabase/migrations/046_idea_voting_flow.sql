-- ============================================================
-- Idea voting as a step: sent out, to a chosen audience, then finalized
-- ============================================================
--
-- 045 opened voting the moment an idea existed. The organizers asked for an
-- order instead: the committee gathers ideas, sends the list out, the family
-- (or only the committee) votes until the closing date, and the winners move
-- to a finalized list where their dates, times and costs get filled in.
--
-- So voting now has a start as well as an end. Nobody votes before the list is
-- sent, and only the chosen audience votes after.

-- ---- per-reunion settings ----
alter table reunions
  -- Who votes on the ideas. Fixed once voting opens: narrowing it afterwards
  -- would leave votes standing from people who may no longer cast them.
  add column ideas_voters text not null default 'everyone'
    check (ideas_voters in ('everyone', 'committee')),
  -- When the committee sent the list out. Null means voting has not opened.
  add column ideas_voting_opened_at timestamptz;

-- ---- the finalized list ----
-- Set when the committee puts an idea on the list of activities that will
-- happen; cleared to take it off again. A timestamp rather than a flag so the
-- list keeps the order things were chosen in.
alter table reunion_ideas
  add column finalized_at timestamptz;

-- ---- is voting open? ----
-- Now needs the list to have been sent as well as the closing date not to
-- have passed. Still false outside the active family.
create or replace function idea_voting_open(p_idea uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce((
    select r.ideas_voting_opened_at is not null
       and (r.ideas_voting_closes_at is null or now() < r.ideas_voting_closes_at)
    from reunion_ideas i
    join reunions r on r.id = i.reunion_id
    where i.id = p_idea
      and i.family_id = active_family_id()
  ), false);
$$;

-- ---- may this person vote on this idea right now? ----
-- Open, and the caller is in the audience. What the vote policies check.
create or replace function idea_vote_allowed(p_idea uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select idea_voting_open(p_idea) and coalesce((
    select r.ideas_voters = 'everyone' or coalesce(is_committee_role(get_my_role()), false)
    from reunion_ideas i
    join reunions r on r.id = i.reunion_id
    where i.id = p_idea
      and i.family_id = active_family_id()
  ), false);
$$;

revoke execute on function idea_vote_allowed(uuid) from public, anon;
grant execute on function idea_vote_allowed(uuid) to authenticated;

drop policy "IdeaVotes: members vote as themselves while voting is open" on idea_votes;
drop policy "IdeaVotes: members take back their vote while voting is open" on idea_votes;

create policy "IdeaVotes: voters vote as themselves while voting is open" on idea_votes
  for insert to authenticated
  with check (member_id = get_my_member_id() and idea_vote_allowed(idea_id));

create policy "IdeaVotes: voters take back their vote while voting is open" on idea_votes
  for delete to authenticated
  using (member_id = get_my_member_id() and idea_vote_allowed(idea_id));

-- ---- settings: deadline, winners, audience ----
-- Replaces 045's three-argument version rather than overloading it.
drop function set_idea_voting(uuid, timestamptz, integer);

create or replace function set_idea_voting(
  p_reunion uuid,
  p_closes_at timestamptz,
  p_winner_count integer,
  p_voters text
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_opened timestamptz;
  v_voters text;
begin
  if not coalesce(is_committee_role(get_my_role()), false) then
    raise exception 'Only the committee can change idea voting'
      using errcode = 'insufficient_privilege';
  end if;

  select ideas_voting_opened_at, ideas_voters into v_opened, v_voters
  from reunions
  where id = p_reunion
    and family_id = active_family_id();

  if not found then
    raise exception 'That reunion no longer exists'
      using errcode = 'no_data_found';
  end if;

  if v_opened is not null and p_voters is distinct from v_voters then
    raise exception 'Who votes cannot change once voting has opened'
      using errcode = 'check_violation';
  end if;

  update reunions
  set ideas_voting_closes_at = p_closes_at,
      ideas_winner_count = p_winner_count,
      ideas_voters = p_voters
  where id = p_reunion
    and family_id = active_family_id();
end;
$$;

revoke execute on function set_idea_voting(uuid, timestamptz, integer, text) from public, anon;
grant execute on function set_idea_voting(uuid, timestamptz, integer, text) to authenticated;

-- ---- sending the list out ----
-- Stamps the opening time once and only once, and says whether this call was
-- the one that did it, so the app emails the family a single time however
-- often the button is pressed.
--
-- When everyone votes it also posts the announcement that is the notice in
-- the app. Done here, not by the app, because the announcements insert policy
-- (001) predates the treasurer role, and a treasurer may send the list too.
create or replace function open_idea_voting(
  p_reunion uuid,
  p_title text,
  p_body text
)
returns table (opened_at timestamptz, newly_opened boolean, voters text)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member uuid := get_my_member_id();
  v_opened timestamptz;
  v_voters text;
begin
  if not coalesce(is_committee_role(get_my_role()), false) then
    raise exception 'Only the committee can send ideas out for voting'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (
    select 1 from reunions where id = p_reunion and family_id = active_family_id()
  ) then
    raise exception 'That reunion no longer exists'
      using errcode = 'no_data_found';
  end if;

  if not exists (select 1 from reunion_ideas where reunion_id = p_reunion) then
    raise exception 'Add at least one idea before sending the list out'
      using errcode = 'check_violation';
  end if;

  update reunions
  set ideas_voting_opened_at = now()
  where id = p_reunion
    and family_id = active_family_id()
    and ideas_voting_opened_at is null
  returning ideas_voting_opened_at, ideas_voters into v_opened, v_voters;

  if v_opened is null then
    -- Already sent: report when, and that nothing new happened.
    select r.ideas_voting_opened_at, r.ideas_voters into v_opened, v_voters
    from reunions r
    where r.id = p_reunion;
    return query select v_opened, false, v_voters;
    return;
  end if;

  if v_voters = 'everyone' and length(btrim(coalesce(p_title, ''))) > 0 then
    insert into announcements (reunion_id, title, body, pinned, created_by)
    values (p_reunion, btrim(p_title), coalesce(p_body, ''), false, v_member);
  end if;

  return query select v_opened, true, v_voters;
end;
$$;

revoke execute on function open_idea_voting(uuid, text, text) from public, anon;
grant execute on function open_idea_voting(uuid, text, text) to authenticated;
