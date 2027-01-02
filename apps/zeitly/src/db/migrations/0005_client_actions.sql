-- Ids of timer actions that a device has sent (offline queue). A repeat with the same id changes nothing.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_client_actions'));

create table if not exists zt_client_actions (
  user_id uuid not null references zt_users(id) on delete cascade,
  client_id uuid not null,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, client_id)
);
create index if not exists zt_client_actions_created_idx on zt_client_actions (created_at);

do $$
begin
  alter table zt_client_actions enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_client_actions from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_client_actions from authenticated; end if;
end $$;
