-- Shared tablet clock: people without an e-mail address, paired tablets and PINs.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_tablets'));

alter table zt_users alter column email drop not null;

create table if not exists zt_tablets (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  name text not null,
  code_hash text unique,
  code_expires_at timestamptz,
  token_hash text unique,
  paired_at timestamptz,
  last_seen_at timestamptz,
  created_by uuid references zt_users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists zt_tablets_org_idx on zt_tablets (org_id);

create table if not exists zt_pins (
  user_id uuid primary key references zt_users(id) on delete cascade,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  pin_hash text not null,
  set_by uuid references zt_users(id) on delete set null,
  set_at timestamptz not null default now()
);
create index if not exists zt_pins_org_idx on zt_pins (org_id);

do $$
declare t text;
begin
  foreach t in array array['zt_tablets','zt_pins'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
