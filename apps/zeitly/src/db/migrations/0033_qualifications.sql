-- What somebody has learned or may do (forklift licence, first aid), until when, and what a shift needs of it.
create table if not exists zt_qualifications (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  name text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists zt_qualifications_name_idx on zt_qualifications (org_id, lower(name));

create table if not exists zt_user_qualifications (
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  qualification_id uuid not null references zt_qualifications(id) on delete cascade,
  -- the last day it is good for; null = without end
  valid_until date,
  created_at timestamptz not null default now(),
  primary key (user_id, qualification_id)
);
create index if not exists zt_user_qualifications_org_idx on zt_user_qualifications (org_id);
create index if not exists zt_user_qualifications_of_idx on zt_user_qualifications (qualification_id);

alter table zt_shifts add column if not exists needs uuid[] not null default '{}';
alter table zt_shift_templates add column if not exists needs uuid[] not null default '{}';

do $$
declare t text;
begin
  foreach t in array array['zt_qualifications', 'zt_user_qualifications'] loop
    execute format('alter table %I enable row level security', t);
    if exists (select 1 from pg_roles where rolname = 'anon') then execute format('revoke all on %I from anon', t); end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then execute format('revoke all on %I from authenticated', t); end if;
  end loop;
end $$;
