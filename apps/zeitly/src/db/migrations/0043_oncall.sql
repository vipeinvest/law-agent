-- Who is on call when, one row for each day on which a duty begins. An end that is not after the start is on the next day.
create table if not exists zt_oncall (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  date date not null,
  start_time text not null,
  end_time text not null,
  created_at timestamptz not null default now(),
  created_by uuid references zt_users(id) on delete set null,
  unique (user_id, date)
);
create index if not exists zt_oncall_org_idx on zt_oncall (org_id, date);

do $$
begin
  alter table zt_oncall enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_oncall from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_oncall from authenticated; end if;
end $$;
