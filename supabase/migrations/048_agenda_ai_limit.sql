-- ============================================================
-- A daily limit on AI agenda drafts
-- ============================================================
--
-- Each draft is a paid request to Anthropic, so a family gets ten in any 24
-- hours. A row is claimed before the request is sent, so one that fails or
-- times out counts too: it may still have been charged for.
--
-- Only the claim is kept. The suggestions are not stored; the ones the
-- committee picks become ordinary events of the draft agenda.
--
-- Not tied to a reunion, so deleting one does not give the drafts back.

create table agenda_ai_requests (
  id uuid primary key default uuid_generate_v4(),
  family_id uuid not null references families(id) on delete cascade,
  requested_by uuid references members(id) on delete set null,
  created_at timestamptz not null default now()
);

create index agenda_ai_requests_family_idx on agenda_ai_requests (family_id, created_at);
create index agenda_ai_requests_member_idx on agenda_ai_requests (requested_by);

create trigger agenda_ai_requests_family before insert or update on agenda_ai_requests
  for each row execute function set_family_id();

alter table agenda_ai_requests enable row level security;

create policy "Family wall: agenda_ai_requests" on agenda_ai_requests
  as restrictive for all to authenticated
  using (family_id = (select active_family_id()))
  with check (family_id = (select active_family_id()));

-- The committee can see the count. Nobody writes here directly: with no insert,
-- update or delete policy, the function below is the only way in, and there is
-- no way to take a claim back.
create policy "AgendaAiRequests: committee can view" on agenda_ai_requests
  for select to authenticated using (is_committee_role(get_my_role()));

-- ---- claim one draft ----
-- True when the caller may go ahead, false when the family has used today's.
create or replace function claim_agenda_ai_request(p_reunion uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_family uuid := active_family_id();
  v_recent integer;
begin
  if not coalesce(is_committee_role(get_my_role()), false) then
    raise exception 'Only the committee can draft the agenda'
      using errcode = 'insufficient_privilege';
  end if;

  if not exists (
    select 1 from reunions
    where id = p_reunion and family_id = v_family and agenda_published_at is null
  ) then
    raise exception 'That agenda is not a draft'
      using errcode = 'no_data_found';
  end if;

  -- One claim at a time per family, so two at once cannot both be the tenth.
  perform pg_advisory_xact_lock(hashtextextended('agenda_ai:' || v_family::text, 0));

  select count(*) into v_recent
  from agenda_ai_requests
  where family_id = v_family and created_at > now() - interval '24 hours';
  if v_recent >= 10 then
    return false;
  end if;

  insert into agenda_ai_requests (family_id, requested_by)
  values (v_family, get_my_member_id());
  return true;
end;
$$;

revoke execute on function claim_agenda_ai_request(uuid) from public, anon;
grant execute on function claim_agenda_ai_request(uuid) to authenticated;
