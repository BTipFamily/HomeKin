-- ============================================================
-- The agenda as a draft until the committee shares it
-- ============================================================
--
-- The organizers asked for an order: the committee builds the agenda from the
-- finalized activities, reviews it, and only then shares it with the family,
-- who register for what they will attend. So a reunion's events stay
-- committee-only until the agenda is published, and the family is told when
-- it is.
--
-- One switch per reunion rather than one per event: there is one moment the
-- family is told, and an agenda half shared is harder to explain than one not
-- shared yet. After that moment, events the committee adds appear straight
-- away, as they always have.
--
-- Also here: an activity can run on more than one day of the reunion (the pool
-- all weekend, breakfast each morning), at the same time each day, with one
-- signup and one price covering all of them.

-- ---- reunions: when the agenda was shared ----
-- Every reunion that has events today counts as shared: adding the column with a
-- default of now() fills it in for them, so applying this hides nothing anyone
-- can see now. The app creates new reunions with it null (src/lib/actions/
-- reunion-wizard.ts), which is where the draft stage starts.
alter table reunions
  add column agenda_published_at timestamptz default now();

-- Except one with no events yet: it has nothing to hide, and counting it as
-- shared would leave its committee no draft to review and no way to share it.
update reunions r
set agenda_published_at = null
where not exists (select 1 from sub_events se where se.reunion_id = r.id);

-- ---- sub_events: further days ----
-- `date` stays the first day: deadlines, reminders, statements and the ledger
-- all read it and need not change. These are the other days, same time.
alter table sub_events
  add column extra_dates date[] not null default '{}',
  add constraint sub_events_extra_dates_after_first
    check (date < all (extra_dates) and cardinality(extra_dates) <= 30);

-- ---- may this person see this reunion's events? ----
-- The committee always; everyone else once the agenda is shared. security
-- definer so the policies below can read the reunion whatever the caller's
-- own policies say. False outside the active family.
create or replace function agenda_visible(p_reunion uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce(is_committee_role(get_my_role()), false) or coalesce((
    select r.agenda_published_at is not null
    from reunions r
    where r.id = p_reunion
      and r.family_id = active_family_id()
  ), false);
$$;

revoke execute on function agenda_visible(uuid) from public, anon;
grant execute on function agenda_visible(uuid) to authenticated;

create or replace function event_visible(p_event uuid)
returns boolean
language sql
security definer
set search_path = public
stable
as $$
  select coalesce((
    select agenda_visible(se.reunion_id)
    from sub_events se
    where se.id = p_event
      and se.family_id = active_family_id()
  ), false);
$$;

revoke execute on function event_visible(uuid) from public, anon;
grant execute on function event_visible(uuid) to authenticated;

-- ---- RLS ----
drop policy "SubEvents: authenticated users can view" on sub_events;

create policy "SubEvents: committee always, family once the agenda is shared" on sub_events
  for select to authenticated
  using (agenda_visible(reunion_id));

-- An event's id is not secret (an idea links to it), so the signup itself
-- must be refused too, not just the event hidden.
drop policy "Signups: members can sign up themselves" on signups;

create policy "Signups: members sign up themselves for shared events" on signups
  for insert to authenticated
  with check (member_id = get_my_member_id() and event_visible(sub_event_id));

-- What hangs off a draft event is part of the draft.
drop policy "EventDeadlines: authenticated users can view" on event_deadlines;
create policy "EventDeadlines: visible with their event" on event_deadlines
  for select to authenticated using (event_visible(sub_event_id));

drop policy "EventPriceTiers: authenticated can view" on event_price_tiers;
create policy "EventPriceTiers: visible with their event" on event_price_tiers
  for select to authenticated using (event_visible(sub_event_id));

-- Headcounts list event ids, so they follow the same rule.
create or replace function event_headcounts(p_reunion uuid)
returns table (sub_event_id uuid, headcount integer)
language sql
stable
security definer
set search_path = public
as $$
  select se.id, coalesce(sum(s.headcount), 0)::integer
  from sub_events se
  left join signups s on s.sub_event_id = se.id
  where se.reunion_id = p_reunion
    and se.family_id = active_family_id()
    and agenda_visible(p_reunion)
  group by se.id;
$$;

-- ---- sharing the agenda ----
-- Stamps the time once and says whether this call was the one that did, so
-- the app emails the family a single time however often the button is
-- pressed. Posts the announcement that is the notice in the app, here rather
-- than in the app because the announcements insert policy (001) predates the
-- treasurer role. One way: there is no unpublishing, because by then families
-- may have signed up.
create or replace function publish_agenda(
  p_reunion uuid,
  p_title text,
  p_body text
)
returns table (published_at timestamptz, newly_published boolean, event_count integer)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_member uuid := get_my_member_id();
  v_published timestamptz;
  v_events integer;
begin
  if not coalesce(is_committee_role(get_my_role()), false) then
    raise exception 'Only the committee can share the agenda'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (
    select 1 from reunions where id = p_reunion and family_id = active_family_id()
  ) then
    raise exception 'That reunion no longer exists'
      using errcode = 'no_data_found';
  end if;

  select count(*) into v_events from sub_events where reunion_id = p_reunion;
  if v_events = 0 then
    raise exception 'Add at least one event before sharing the agenda'
      using errcode = 'check_violation';
  end if;

  update reunions
  set agenda_published_at = now()
  where id = p_reunion
    and family_id = active_family_id()
    and agenda_published_at is null
  returning agenda_published_at into v_published;

  if v_published is null then
    select r.agenda_published_at into v_published from reunions r where r.id = p_reunion;
    return query select v_published, false, v_events;
    return;
  end if;

  if length(btrim(coalesce(p_title, ''))) > 0 then
    insert into announcements (reunion_id, title, body, pinned, created_by)
    values (p_reunion, btrim(p_title), coalesce(p_body, ''), true, v_member);
  end if;

  return query select v_published, true, v_events;
end;
$$;

revoke execute on function publish_agenda(uuid, text, text) from public, anon;
grant execute on function publish_agenda(uuid, text, text) to authenticated;
