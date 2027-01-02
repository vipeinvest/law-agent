-- Business journeys: when and where to, for the daily and the night allowance.
create table if not exists zt_journeys (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  -- by the clock at home
  from_date date not null,
  from_time text not null check (from_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  to_date date not null,
  to_time text not null check (to_time ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  destination text not null,
  -- null at home; elsewhere the office enters what the country is worth
  country text,
  purpose text not null,
  -- nights without a bill that the company pays
  nights int not null default 0 check (nights >= 0),
  -- lunches and dinners that were paid for, by day: {"2026-03-02": 1}
  meals jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- one form saved twice after a lost answer is one journey
  request uuid,
  -- turned down, with the reason
  refused text,
  -- paid with these items; without them, or when they are taken out again, the journey is open
  day_item uuid references zt_pay_items(id) on delete set null,
  night_item uuid references zt_pay_items(id) on delete set null,
  -- what was paid for it, whatever the rates are later
  day_amount numeric(8,2),
  night_amount numeric(8,2),
  -- abroad: looked at, and there is nothing to pay
  nothing_due boolean not null default false,
  check ((to_date, to_time) > (from_date, from_time))
);
create index if not exists zt_journeys_user_idx on zt_journeys (user_id, to_date);
create index if not exists zt_journeys_org_idx on zt_journeys (org_id, to_date);
create index if not exists zt_journeys_day_item_idx on zt_journeys (day_item) where day_item is not null;
create index if not exists zt_journeys_night_item_idx on zt_journeys (night_item) where night_item is not null;
create unique index if not exists zt_journeys_request_idx on zt_journeys (user_id, request);

do $$
begin
  alter table zt_journeys enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_journeys from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_journeys from authenticated; end if;
end $$;
