-- When a nightly job last ended well, so that one that stopped is noticed. Written by ops/backup.sh.
create table if not exists zt_jobs (
  name text primary key,
  ok_at timestamptz not null default now()
);

do $$
begin
  alter table zt_jobs enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_jobs from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_jobs from authenticated; end if;
end $$;
