-- Counters for login limits (code requests, code entries). Keys hold a connection address or a keyed hash of
-- an e-mail address, never the address itself. New table only: existing data is not touched.
create table if not exists zt_rate_limits (
  key text primary key,
  count int not null default 0,
  resets_at timestamptz not null
);
create index if not exists zt_rate_limits_resets_idx on zt_rate_limits (resets_at);

alter table zt_rate_limits enable row level security;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    revoke all on zt_rate_limits from anon;
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    revoke all on zt_rate_limits from authenticated;
  end if;
end $$;
