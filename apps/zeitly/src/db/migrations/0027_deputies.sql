-- Who looks after the team of somebody who leads one, while they are away. Only for people who lead or administer already.
create table if not exists zt_deputies (
  id uuid primary key,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  deputy_id uuid not null references zt_users(id) on delete cascade,
  date_from date not null,
  date_to date not null check (date_to >= date_from),
  created_at timestamptz not null default now(),
  created_by uuid references zt_users(id) on delete set null,
  check (deputy_id <> user_id)
);
create index if not exists zt_deputies_deputy_idx on zt_deputies (org_id, deputy_id, date_to);
create index if not exists zt_deputies_user_idx on zt_deputies (org_id, user_id, date_to);

do $$
begin
  alter table zt_deputies enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_deputies from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_deputies from authenticated; end if;
end $$;
