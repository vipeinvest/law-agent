-- The own shifts in the calendar of a phone: one secret address per person, stored as a check value only.
create table if not exists zt_calendar_links (
  user_id uuid primary key references zt_users(id) on delete cascade,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  -- when a calendar last asked, to the hour
  used_at timestamptz
);
create index if not exists zt_calendar_links_org_idx on zt_calendar_links (org_id);

do $$
begin
  alter table zt_calendar_links enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_calendar_links from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_calendar_links from authenticated; end if;
end $$;
