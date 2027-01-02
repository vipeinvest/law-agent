-- Requests to correct a month that is closed already, and what payroll was told about a month.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_corrections'));

create table if not exists zt_corrections (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  requested_by uuid references zt_users(id) on delete set null,
  action text not null check (action in ('entry_create','entry_update','entry_delete','absence_create','absence_delete')),
  target_id uuid,
  before jsonb,
  change jsonb,
  date_from date not null,
  date_to date not null,
  reason text not null,
  status text not null default 'open' check (status in ('open','applied','rejected','withdrawn')),
  decided_by uuid references zt_users(id) on delete set null,
  decided_at timestamptz,
  decision_note text,
  -- made in a month that was handed in or approved already: named in the time record
  after_close boolean not null default false,
  created_at timestamptz not null default now(),
  check (date_to >= date_from)
);
create index if not exists zt_corrections_user_idx on zt_corrections (org_id, user_id, date_from);
create unique index if not exists zt_corrections_target_idx on zt_corrections (target_id) where status = 'open' and target_id is not null;

create table if not exists zt_payroll_reports (
  id bigint generated always as identity primary key,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  year int not null,
  month int not null check (month between 1 and 12),
  figures jsonb not null,
  reported_at timestamptz not null default now(),
  reported_by uuid references zt_users(id) on delete set null
);
create index if not exists zt_payroll_reports_idx on zt_payroll_reports (org_id, user_id, year, month, id desc);

do $$
declare t text;
begin
  foreach t in array array['zt_corrections','zt_payroll_reports'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
