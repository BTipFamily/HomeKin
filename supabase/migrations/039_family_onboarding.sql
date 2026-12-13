-- Families that are still being set up admit nobody.
--
-- A new family starts in `setup` while its organizer goes through onboarding,
-- and may wait in `pending_approval` after that. Its invite codes exist (the
-- organizer makes them during onboarding) but must not work until the family
-- is `active`; the app refuses to claim them (claimInviteCode), and the signup
-- page asks this function, which now says so in a word of its own rather than
-- calling a perfectly good code invalid.

create or replace function check_invite_code(p_code text)
returns text
language sql
stable
security definer
set search_path = public
as $$
  select case
    when ic.id is null then 'invalid'
    when ic.used_at is not null then 'used'
    when ic.expires_at is not null and ic.expires_at < now() then 'expired'
    when f.status is distinct from 'active' then 'not_open'
    else 'valid'
  end
  from (select 1) one
  left join invite_codes ic on ic.code = upper(btrim(p_code))
  left join families f on f.id = ic.family_id;
$$;

comment on function check_invite_code(text) is
  'Whether one invite code can be used: valid, used, expired, not_open (its family is not active yet) or invalid. Reveals nothing else.';

revoke execute on function check_invite_code(text) from public;
grant execute on function check_invite_code(text) to anon, authenticated;

-- One family in setup per organizer at a time: a double-submitted "create my
-- family" form resumes the first rather than making two.
create unique index families_one_setup_per_creator
  on families (created_by) where status = 'setup';
