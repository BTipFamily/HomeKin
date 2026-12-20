-- Minimal stand-in for the parts of a Supabase project the migrations lean on,
-- so the schema can be exercised against a plain Postgres cluster.
create extension if not exists "uuid-ossp";

do $$ begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role; end if;
end $$;

-- Supabase's own defaults: every table, sequence and function created in
-- public is open to anon, authenticated and service_role until a migration
-- revokes it. Tests that check a write is refused rely on the migration's
-- revokes, not on a grant the test forgot to make.
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;

create schema if not exists auth;
create schema if not exists storage;

create table if not exists auth.users (
  id uuid primary key default uuid_generate_v4(),
  email text
);

create table if not exists storage.buckets (
  id text primary key,
  name text,
  public boolean default false
);

create table if not exists storage.objects (
  id uuid primary key default uuid_generate_v4(),
  bucket_id text,
  name text,
  owner uuid
);

-- Tests set this GUC to impersonate a signed-in user.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;

create or replace function auth.role()
returns text
language sql
stable
as $$
  select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), 'authenticated')
$$;
create extension if not exists pgcrypto;
alter table storage.buckets add column if not exists file_size_limit bigint;
alter table storage.buckets add column if not exists allowed_mime_types text[];

-- Test-only helpers for the 040 ledger. Bodies resolve at call time, so they
-- can be defined before the tables they use exist.

-- A charge, the way the app's own writes would make one.
create or replace function test_charge(
  p_payer uuid, p_reunion uuid, p_sub_event uuid, p_cents bigint,
  p_quantity integer default 1, p_kind text default 'event', p_id uuid default null
) returns uuid language plpgsql as $$
declare v_id uuid;
begin
  insert into charges (id, reunion_id, payer_member_id, kind, sub_event_id, description, quantity, unit_amount_cents)
  values (coalesce(p_id, gen_random_uuid()), p_reunion, p_payer, p_kind, p_sub_event,
          coalesce((select name from sub_events where id = p_sub_event), 'General fund'),
          p_quantity, p_cents / p_quantity)
  returning id into v_id;
  return v_id;
end $$;

-- A payment against one charge, with its allocation, in one statement (the
-- allocation total is checked at commit).
create or replace function test_pay(
  p_charge uuid, p_cents bigint, p_method text default 'zelle', p_status text default 'succeeded'
) returns uuid language plpgsql as $$
declare v_id uuid; c record;
begin
  select * into c from charges where id = p_charge;
  insert into payments (reunion_id, payer_member_id, method, amount_cents, status, created_by, paid_at)
  values (c.reunion_id, c.payer_member_id, p_method, p_cents, p_status, c.payer_member_id, now())
  returning id into v_id;
  insert into payment_allocations (payment_id, charge_id, amount_cents) values (v_id, p_charge, p_cents);
  return v_id;
end $$;
