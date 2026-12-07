-- 001: Edu Style key-value store (replaces Upstash Redis).
-- Holds the owner's Google refresh token, the booking settings, the price list
-- and short-lived idempotency keys (claim_once). The app reaches it only from
-- the server with the service_role key; anon / authenticated get nothing.

create schema if not exists edustyle;

create table if not exists edustyle.kv (
  key        text primary key,
  value      text not null,
  expires_at timestamptz,               -- null = never expires
  updated_at timestamptz not null default now()
);

-- Lets a periodic cleanup find expired idempotency rows cheaply.
create index if not exists kv_expires_at_idx on edustyle.kv (expires_at)
  where expires_at is not null;

-- Atomic "set if absent or expired". Returns true only for the caller that
-- inserted the row or took over an expired one. The ON CONFLICT path locks the
-- existing row, so two concurrent callers can never both get true.
create or replace function edustyle.claim_once(p_key text, p_ttl_seconds integer)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  claimed boolean;
begin
  insert into edustyle.kv as kv (key, value, expires_at, updated_at)
  values (p_key, '1', now() + make_interval(secs => p_ttl_seconds), now())
  on conflict (key) do update
    set value = excluded.value,
        expires_at = excluded.expires_at,
        updated_at = now()
    where kv.expires_at is not null and kv.expires_at <= now()
  returning true into claimed;
  return coalesce(claimed, false);
end;
$$;

-- Lock the schema to the server key only.
alter table edustyle.kv enable row level security;  -- no policies on purpose

revoke all on schema edustyle from public, anon, authenticated;
revoke all on all tables in schema edustyle from anon, authenticated;
revoke all on all sequences in schema edustyle from anon, authenticated;
revoke all on all functions in schema edustyle from public, anon, authenticated;
alter default privileges in schema edustyle revoke all on tables from anon, authenticated;
alter default privileges in schema edustyle revoke all on sequences from anon, authenticated;
alter default privileges in schema edustyle revoke all on functions from public, anon, authenticated;

grant usage on schema edustyle to service_role;
grant select, insert, update, delete on edustyle.kv to service_role;
grant execute on function edustyle.claim_once(text, integer) to service_role;
