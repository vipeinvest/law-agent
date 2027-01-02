-- Companies that register themselves: the request waits in zt_signups until the code from the mail is entered.
-- trial_ends_at is null for companies set up by hand, which means no limit.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_signup'));

create table if not exists zt_signups (
  id uuid primary key,
  email text not null,
  company text not null,
  name text not null,
  weekly_minutes int not null,
  code_hash text not null,
  attempts int not null default 0,
  terms_version text not null,
  ip text,
  expires_at timestamptz not null,
  consumed_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists zt_signups_created_idx on zt_signups (created_at);

alter table zt_orgs add column if not exists trial_ends_at timestamptz;
alter table zt_orgs add column if not exists terms_version text;
alter table zt_orgs add column if not exists terms_accepted_at timestamptz;
alter table zt_orgs add column if not exists terms_accepted_by text;

do $$
begin
  alter table zt_signups enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_signups from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_signups from authenticated; end if;
end $$;
