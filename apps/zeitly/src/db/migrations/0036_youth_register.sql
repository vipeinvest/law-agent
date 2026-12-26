-- What the list of young people (§ 26 KJBG) says besides name, date of birth, first day and vacation.
create table if not exists zt_youth_records (
  user_id uuid primary key references zt_users(id) on delete cascade,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  residence text not null default '',
  job text not null default '',
  guardians text not null default '',
  guardians_residence text not null default '',
  -- an earlier time on the list, when the contract now says something else (back at 18 or later)
  former_from date,
  former_until date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists zt_youth_records_org_idx on zt_youth_records (org_id);

do $$
begin
  alter table zt_youth_records enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_youth_records from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_youth_records from authenticated; end if;
end $$;
