-- Nobody can give themselves a role, or take over somebody else's profile.
--
-- Two ways in, both reachable with nothing but the public API key:
--
-- 1. The update policies on `members` say which ROWS a person may edit (their
--    own, or any for the committee) but not which COLUMNS. So a member could
--    send `role = 'admin'` for their own row, and the committee could promote
--    themselves or point an admin's profile at their own login.
--
-- 2. merge_dedup_move() takes a table and column name and runs with the
--    owner's rights, for merge_members() to call. 028 revoked it from PUBLIC,
--    but Supabase grants execute on new functions to anon and authenticated
--    directly, so the revoke left both able to call it.
--
-- Who still can: server code under the service role (which checks for an admin
-- first) and the security-definer functions (merge_members, delete_member),
-- because inside those current_user is the owner, not the caller.

create or replace function members_protect_access_columns()
returns trigger
language plpgsql
-- Deliberately not security definer: current_user has to be the caller's role.
set search_path = public
as $$
begin
  if current_user not in ('anon', 'authenticated') then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.role is distinct from 'member' then
      raise exception 'A new profile starts as a member. An admin can change the role afterwards.'
        using errcode = 'insufficient_privilege';
    end if;
    return new;
  end if;

  if new.role is distinct from old.role then
    raise exception 'Roles can only be changed by an admin, from the members page.'
      using errcode = 'insufficient_privilege';
  end if;

  -- Who the profile belongs to, and where. Changing any of these hands one
  -- person's access to another.
  if new.id is distinct from old.id
     or new.auth_user_id is distinct from old.auth_user_id
     or new.family_id is distinct from old.family_id
     or new.created_by_proxy is distinct from old.created_by_proxy then
    raise exception 'The login and family of a profile cannot be edited.'
      using errcode = 'insufficient_privilege';
  end if;

  return new;
end $$;

comment on function members_protect_access_columns() is
  'Refuses direct API changes to members.role, auth_user_id, family_id and created_by_proxy. Server code and security-definer functions are unaffected.';

create trigger members_protect_access
  before insert or update on members
  for each row execute function members_protect_access_columns();

revoke execute on function merge_dedup_move(text, text, text[], uuid, uuid)
  from public, anon, authenticated;
