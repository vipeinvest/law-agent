-- For people without an e-mail address: a link the company sends them, with which they enter their own. One per person, usable once, stored as a check value only.
create table if not exists zt_join_links (
  user_id uuid primary key references zt_users(id) on delete cascade,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index if not exists zt_join_links_org_idx on zt_join_links (org_id);

do $$
begin
  alter table zt_join_links enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_join_links from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_join_links from authenticated; end if;
end $$;
