-- What payroll gets besides hours and days: bonuses, allowances, kilometres, deductions of one person and month.
-- An item is never changed: it is removed and entered anew until payroll has it, afterwards only countered.
create table if not exists zt_pay_items (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  year int not null,
  month int not null check (month between 1 and 12),
  label text not null,
  code text not null default '',
  qty numeric(10,2) not null check (qty <> 0),
  unit text not null check (unit in ('eur','h','d','st','km')),
  created_at timestamptz not null default now(),
  created_by uuid references zt_users(id) on delete set null,
  -- one form saved twice after a lost answer is one item
  request uuid,
  -- handed over to payroll
  reported_at timestamptz,
  reported_by uuid references zt_users(id) on delete set null
);
create index if not exists zt_pay_items_month_idx on zt_pay_items (org_id, year, month);
create unique index if not exists zt_pay_items_request_idx on zt_pay_items (user_id, request);

do $$
begin
  alter table zt_pay_items enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_pay_items from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_pay_items from authenticated; end if;
end $$;
