-- For which sick leaves the employer has claimed the AUVA's subsidy for continued pay (ASVG § 53b), or will not.
create table if not exists zt_sick_claims (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  -- first and last day of the sick leave when it was marked
  date_from date not null,
  date_to date not null,
  status text not null check (status in ('claimed','skipped')),
  -- what is left of a mark after a part of its sick leave was marked anew
  rest boolean not null default false,
  created_at timestamptz not null default now(),
  unique (user_id, date_from)
);
create index if not exists zt_sick_claims_org_idx on zt_sick_claims (org_id);

do $$
begin
  alter table zt_sick_claims enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_sick_claims from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_sick_claims from authenticated; end if;
end $$;
