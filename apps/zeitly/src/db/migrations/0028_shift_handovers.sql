-- Somebody would like to give away a shift of their own. Until somebody else has it, it stays theirs.
create table if not exists zt_shift_handovers (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  shift_id uuid not null references zt_shifts(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  -- the shift as the person knew it; when it changes afterwards the wish is void
  offered jsonb not null,
  status text not null default 'open' check (status in ('open','withdrawn','declined','done')),
  created_at timestamptz not null default now(),
  answered_at timestamptz
);
create unique index if not exists zt_shift_handovers_open_idx on zt_shift_handovers (shift_id) where status = 'open';
create index if not exists zt_shift_handovers_user_idx on zt_shift_handovers (org_id, user_id);

-- the wish an offer comes from; null: whoever plans has asked
alter table zt_shift_offers add column if not exists handover_id uuid references zt_shift_handovers(id) on delete cascade;

do $$
begin
  alter table zt_shift_handovers enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_shift_handovers from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_shift_handovers from authenticated; end if;
end $$;
