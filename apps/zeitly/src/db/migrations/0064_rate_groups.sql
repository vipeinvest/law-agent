-- Offices sell an hour of whoever leads a project for more than one of drawing: what the customer pays, without tax, goes by the group of the person.
create table if not exists zt_rate_groups (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  name text not null,
  rate numeric(8,2) not null check (rate >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists zt_rate_groups_name_idx on zt_rate_groups (org_id, lower(name));
alter table zt_users add column if not exists rate_group_id uuid references zt_rate_groups(id) on delete set null;
alter table zt_projects add column if not exists by_group boolean not null default false;

do $$
begin
  alter table zt_rate_groups enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_rate_groups from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_rate_groups from authenticated; end if;
end $$;
