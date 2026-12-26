-- Trips for work in the own car, motorcycle or on the own bicycle: what a logbook needs for the mileage allowance.
create table if not exists zt_trips (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  date date not null,
  origin text not null,
  destination text not null,
  -- back to where it began on the same day; the kilometres are those of both ways
  round_trip boolean not null default false,
  purpose text not null,
  vehicle text not null check (vehicle in ('car','motorcycle','bike')),
  km numeric(6,1) not null check (km > 0),
  passengers int not null default 0 check (passengers between 0 and 8),
  -- on the clock of the vehicle when it began
  odometer int check (odometer >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- one form saved twice after a lost answer is one trip
  request uuid,
  -- turned down, with the reason
  refused text,
  -- paid with this item; without it, or when it is taken out again, the trip is open
  pay_item uuid references zt_pay_items(id) on delete set null,
  -- what was paid for it, whatever a kilometre is worth later
  amount numeric(8,2)
);
create index if not exists zt_trips_user_idx on zt_trips (user_id, date);
create index if not exists zt_trips_org_idx on zt_trips (org_id, date);
create index if not exists zt_trips_pay_item_idx on zt_trips (pay_item) where pay_item is not null;
create unique index if not exists zt_trips_request_idx on zt_trips (user_id, request);

do $$
begin
  alter table zt_trips enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_trips from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_trips from authenticated; end if;
end $$;
