-- Two people would like to exchange shifts. Until it is settled both shifts stay where they are.
create table if not exists zt_shift_swaps (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  -- who asks, and who is asked
  user_id uuid not null references zt_users(id) on delete cascade,
  other_id uuid not null references zt_users(id) on delete cascade,
  give_shift uuid not null references zt_shifts(id) on delete cascade,
  take_shift uuid not null references zt_shifts(id) on delete cascade,
  -- both shifts as they were; when one of them changes afterwards the question is void
  give jsonb not null,
  take jsonb not null,
  -- agreed: the two are, and whoever plans decides; declined: by the person asked; refused: by whoever plans
  status text not null default 'open' check (status in ('open','agreed','done','declined','refused','withdrawn')),
  created_at timestamptz not null default now(),
  answered_at timestamptz,
  decided_by uuid references zt_users(id) on delete set null
);
create unique index if not exists zt_shift_swaps_open_idx on zt_shift_swaps (give_shift, take_shift) where status in ('open','agreed');
create index if not exists zt_shift_swaps_user_idx on zt_shift_swaps (org_id, user_id);
create index if not exists zt_shift_swaps_other_idx on zt_shift_swaps (org_id, other_id);
create index if not exists zt_shift_swaps_take_idx on zt_shift_swaps (take_shift);

do $$
begin
  alter table zt_shift_swaps enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_shift_swaps from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_shift_swaps from authenticated; end if;
end $$;
