-- Hardening the family wall from 037.
--
-- Two gaps found in review after 037 was merged, fixed here rather than in 037
-- itself because 037 may already be applied (migrations are applied by hand):
--
-- 1. set_family_id checked only the first parent pointer it was given, and
--    many reference columns were not listed at all, so a row could name a
--    member, reunion or event of another family (a direct message to another
--    family's member, a relationship to one). Every pointer is now checked, and
--    the triggers are rebuilt from each table's foreign keys.
--
-- 2. Migration 001 let anyone signed out read every invite code, so the signup
--    page could check one. With many families that hands out every family's
--    unused codes. Replaced by check_invite_code(code).

-- ============================================================
-- 1. every reference stays inside one family
-- ============================================================

/**
 * BEFORE INSERT OR UPDATE trigger. Arguments come in pairs: a parent table and
 * the column in this row that points at it. Every non-null pointer is checked,
 * and they must all lead to the same family: a row in one family may not name a
 * member, reunion or event of another (a direct message to another family's
 * member, a relationship to one, a signup for one).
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
  v_this uuid;
  v_ref text;
  i integer := 0;
begin
  while i < tg_nargs loop
    v_ref := v_row ->> tg_argv[i + 1];
    if v_ref is not null then
      execute format('select family_id from %I where id = $1', tg_argv[i])
        into v_this using v_ref::uuid;
      -- A missing parent is the foreign key's to report, not ours.
      if v_this is not null then
        if v_parent_family is null then
          v_parent_family := v_this;
        elsif v_this <> v_parent_family then
          raise exception '%.% points into a different family than the rest of the row',
            tg_table_name, tg_argv[i + 1]
            using errcode = 'check_violation';
        end if;
      end if;
    end if;
    i := i + 2;
  end loop;

  if v_parent_family is not null then
    if new.family_id is not null and new.family_id <> v_parent_family then
      raise exception '% row belongs to a different family than its parents', tg_table_name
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

-- One trigger per family-scoped table, its arguments taken from the table's
-- own foreign keys to other family-scoped tables. Generated rather than listed
-- by hand so that no reference column is missed (a hand list checked only one
-- pointer per table) and so the list is right by construction.
do $$
declare
  t text;
  v_args text;
begin
  for t in
    select c.table_name
    from information_schema.columns c
    join information_schema.tables tb
      on tb.table_schema = c.table_schema and tb.table_name = c.table_name
    where c.table_schema = 'public' and c.column_name = 'family_id'
      and tb.table_type = 'BASE TABLE'
  loop
    select string_agg(format('%L, %L', ref.relname, a.attname), ', ' order by a.attname)
      into v_args
    from pg_constraint fk
    join pg_class ref on ref.oid = fk.confrelid
    join pg_attribute a on a.attrelid = fk.conrelid and a.attnum = fk.conkey[1]
    where fk.contype = 'f'
      and fk.conrelid = format('public.%I', t)::regclass
      and array_length(fk.conkey, 1) = 1
      and a.attname <> 'family_id'
      and ref.relnamespace = 'public'::regnamespace
      and exists (
        select 1 from pg_attribute ra
        where ra.attrelid = fk.confrelid and ra.attname = 'family_id' and not ra.attisdropped
      );

    execute format('drop trigger if exists %I on %I', t || '_family', t);
    execute format(
      'create trigger %I before insert or update on %I for each row execute function set_family_id(%s)',
      t || '_family', t, coalesce(v_args, '')
    );
  end loop;
end $$;

-- ============================================================
-- 2. invite codes: answer for one code, never list them
-- ============================================================

-- 001 let anyone signed out read every invite code, so the signup page could
-- check one. With many families that would hand out every family's unused
-- codes, and an unused code is a way in. The page asks this instead: one exact
-- code in, one word out, nothing about which family or who made it.
drop policy if exists "InviteCodes: anon can look up code by value (for signup)" on invite_codes;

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
    else 'valid'
  end
  from (select 1) one
  left join invite_codes ic on ic.code = upper(btrim(p_code));
$$;

comment on function check_invite_code(text) is
  'Whether one invite code can be used: valid, used, expired or invalid. Reveals nothing else.';

revoke execute on function check_invite_code(text) from public;
grant execute on function check_invite_code(text) to anon, authenticated;
