-- What was decided about the overtime of one month of one person instead of the company's rule.
create table if not exists zt_overtime_decisions (
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  year int not null,
  month int not null check (month between 1 and 12),
  mode text not null check (mode in ('pay','time','split')),
  -- minutes to be paid, for 'split' only
  pay50 int not null default 0 check (pay50 >= 0),
  pay100 int not null default 0 check (pay100 >= 0),
  pay_extra int not null default 0 check (pay_extra >= 0),
  created_at timestamptz not null default now(),
  decided_by uuid references zt_users(id) on delete set null,
  primary key (user_id, year, month)
);
create index if not exists zt_overtime_decisions_org_idx on zt_overtime_decisions (org_id, year, month);

-- Changes of the time account by hand: corrections with a reason and credit that is paid out.
create table if not exists zt_account_bookings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  year int not null,
  month int not null check (month between 1 and 12),
  kind text not null check (kind in ('correction','payout','payout50')),
  -- effect on the account; payouts take hours away
  minutes int not null check (minutes <> 0 and (kind = 'correction' or minutes < 0)),
  reason text not null default '',
  created_at timestamptz not null default now(),
  created_by uuid references zt_users(id) on delete set null,
  -- one form saved twice after a lost answer is one booking
  request uuid
);
create index if not exists zt_account_bookings_month_idx on zt_account_bookings (org_id, user_id, year, month);
create unique index if not exists zt_account_bookings_request_idx on zt_account_bookings (user_id, request);

do $$
declare t text;
begin
  foreach t in array array['zt_overtime_decisions', 'zt_account_bookings'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
