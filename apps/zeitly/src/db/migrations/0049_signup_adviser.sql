-- Whoever does the wages for other companies invites them with a link. It belongs to the mailbox, not to the account in one
-- of the companies: none of them can end it, or change the name in it, for the others.
create table if not exists zt_adviser_links (
  token text primary key,
  email text not null unique,
  name text not null,
  created_at timestamptz not null default now()
);
-- the link, if the company that registers wants to give access
alter table zt_signups add column if not exists adviser text;

do $$
begin
  alter table zt_adviser_links enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_adviser_links from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_adviser_links from authenticated; end if;
end $$;
