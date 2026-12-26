-- When people can or cannot work, and shifts that are offered to several people when somebody drops out.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_availability'));

create table if not exists zt_availability (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  kind text not null check (kind in ('no','yes')),
  -- every week on this day (1 = Monday), the dates then being optional limits; null = the days from..to
  weekday smallint check (weekday between 1 and 7),
  date_from date,
  date_to date,
  -- null = from the start or until the end of the day
  time_from text,
  time_to text,
  created_by uuid references zt_users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (weekday is not null or (date_from is not null and date_to is not null)),
  check (date_from is null or date_to is null or date_to >= date_from)
);
create index if not exists zt_availability_user_idx on zt_availability (org_id, user_id);

create table if not exists zt_shift_offers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  shift_id uuid not null references zt_shifts(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  -- the shift as it was offered; when it changes afterwards the offer is void
  offered jsonb not null,
  status text not null default 'open' check (status in ('open','accepted','declined','withdrawn')),
  created_by uuid references zt_users(id) on delete set null,
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create index if not exists zt_shift_offers_shift_idx on zt_shift_offers (shift_id);
create unique index if not exists zt_shift_offers_open_idx on zt_shift_offers (user_id, shift_id) where status = 'open';

-- hours of the shifts somebody else took over while the person was away: [{ shift, date, minutes }]
alter table zt_absences add column if not exists covered jsonb;

do $$
declare t text;
begin
  foreach t in array array['zt_availability','zt_shift_offers'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
