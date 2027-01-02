-- Notices to the team, and who has read them. The recipients are those of the moment it was sent.
create table if not exists zt_notices (
  id uuid primary key,
  org_id uuid not null references zt_orgs(id) on delete cascade,
  title text not null,
  body text not null,
  -- whom it was meant for, as shown: "Alle", "Mein Team", the name of a department
  audience text not null,
  -- last day it is shown; null = until it is withdrawn
  show_until date,
  created_by uuid references zt_users(id) on delete set null,
  created_at timestamptz not null default now(),
  withdrawn_at timestamptz
);
create index if not exists zt_notices_org_idx on zt_notices (org_id, created_at desc);

create table if not exists zt_notice_recipients (
  notice_id uuid not null references zt_notices(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  read_at timestamptz,
  -- null = not asked for; 'open' until the mail is on its way, 'limit' = refused by the daily limit of the trial
  mail text check (mail in ('open','sent','failed','limit')),
  primary key (notice_id, user_id)
);
create index if not exists zt_notice_recipients_user_idx on zt_notice_recipients (user_id);

do $$
declare t text;
begin
  foreach t in array array['zt_notices','zt_notice_recipients'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
