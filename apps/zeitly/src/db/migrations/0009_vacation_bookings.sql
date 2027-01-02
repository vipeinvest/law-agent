-- Vacation account: how many days somebody had left on a day ('start'), and corrections with a reason.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_vacation_bookings'));

create table if not exists zt_vacation_bookings (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  kind text not null check (kind in ('start','correction')),
  date date not null,
  days numeric(6,2) not null check (days between -4000 and 4000),
  note text,
  created_by uuid references zt_users(id) on delete set null,
  created_at timestamptz not null default now(),
  deleted_at timestamptz
);
create index if not exists zt_vacation_bookings_user_idx on zt_vacation_bookings (org_id, user_id, date);
create unique index if not exists zt_vacation_bookings_start_idx on zt_vacation_bookings (user_id, date) where kind = 'start' and deleted_at is null;

do $$
begin
  alter table zt_vacation_bookings enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_vacation_bookings from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_vacation_bookings from authenticated; end if;
end $$;
