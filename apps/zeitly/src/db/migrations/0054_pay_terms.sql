-- What somebody with an all-in salary earns from a month on, to see whether it covers the overtime of a year. For admins and payroll only.
create table if not exists zt_pay_terms (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  -- first day of the month
  valid_from date not null check (extract(day from valid_from) = 1),
  -- before tax, for a month: all of it, and the part for the normal hours
  pay numeric(9,2) not null,
  base numeric(9,2) not null check (base > 0 and base <= pay),
  -- by the collective agreement: base / divider is an hour of overtime without its surcharge
  divider numeric(6,2) not null check (divider > 0),
  created_at timestamptz not null default now(),
  unique (user_id, valid_from)
);
create index if not exists zt_pay_terms_org_idx on zt_pay_terms (org_id);

do $$
begin
  alter table zt_pay_terms enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_pay_terms from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_pay_terms from authenticated; end if;
end $$;
