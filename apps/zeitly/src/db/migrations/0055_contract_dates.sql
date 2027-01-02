-- Days in a contract that somebody has to think of before they are over: the end of the trial period, of a fixed term, or what else was agreed.
create table if not exists zt_contract_dates (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  kind text not null check (kind in ('probation','fixed_term','other')),
  label text check ((kind = 'other') = (label is not null)),
  -- the last day of it, and from when on it is pointed out
  due date not null,
  remind_on date not null check (remind_on <= due),
  -- a trial period counted from the first day of work moves with it
  reckoned text check (reckoned in ('14d','1m','3m')),
  -- who has had a mail about it
  told_to uuid[] not null default '{}',
  done_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists zt_contract_dates_org_idx on zt_contract_dates (org_id, remind_on) where done_at is null;
create unique index if not exists zt_contract_dates_one_idx on zt_contract_dates (user_id, kind) where kind <> 'other' and done_at is null;

do $$
begin
  alter table zt_contract_dates enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_contract_dates from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_contract_dates from authenticated; end if;
end $$;
