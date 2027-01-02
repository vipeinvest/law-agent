-- Days for which somebody hired by the day was registered with the health insurance.
create table if not exists zt_casual_days (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  date date not null,
  created_at timestamptz not null default now(),
  created_by uuid references zt_users(id) on delete set null,
  unique (user_id, date)
);
create index if not exists zt_casual_days_org_idx on zt_casual_days (org_id, date);

do $$
begin
  alter table zt_casual_days enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_casual_days from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_casual_days from authenticated; end if;
end $$;
