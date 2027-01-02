-- A company can be closed: announced for a day, taken back until then, and deleted with everything in it on that day.
alter table zt_orgs add column if not exists closes_at timestamptz;
alter table zt_orgs add column if not exists closing_by text; -- owner, operator or trial
alter table zt_orgs add column if not exists closing_announced timestamptz; -- the first mail about it went out
alter table zt_orgs add column if not exists closing_told timestamptz; -- the day the last reminder was about
alter table zt_orgs add column if not exists closing_kept_at timestamptz; -- taken back; an ended trial is not announced again right away
create index if not exists zt_orgs_closes on zt_orgs (closes_at) where closes_at is not null;

-- Deleting a booking looks for the shift it came from; without this it reads all shifts each time.
create index if not exists zt_shifts_adopted_entry on zt_shifts (adopted_entry_id) where adopted_entry_id is not null;

-- What is left as a proof that it was done, without anything about the staff. `tell` holds the owners' addresses until they have the confirmation.
create table if not exists zt_closed_orgs (
  org_id uuid primary key,
  slug text not null,
  name text not null,
  closing_by text not null,
  was_trial boolean not null default false,
  people int not null,
  entries int not null,
  deleted_at timestamptz not null default now(),
  tell text[] not null default '{}',
  told_at timestamptz -- also set for an hour while the mails go out
);

do $$
begin
  alter table zt_closed_orgs enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_closed_orgs from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_closed_orgs from authenticated; end if;
end $$;
