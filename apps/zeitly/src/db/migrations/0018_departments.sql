-- Departments with a weekly budget for labour costs; a person belongs to one or none.
create table if not exists zt_departments (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  name text not null,
  cost_center text,
  -- cents per week; null = no budget
  weekly_budget integer check (weekly_budget > 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists zt_departments_name_idx on zt_departments (org_id, lower(name));

alter table zt_users add column if not exists department_id uuid references zt_departments(id) on delete set null;
create index if not exists zt_users_department_idx on zt_users (department_id) where department_id is not null;

do $$
begin
  alter table zt_departments enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_departments from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_departments from authenticated; end if;
end $$;
