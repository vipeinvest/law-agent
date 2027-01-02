-- What was done at a customer's, signed there on the phone. Once saved only the office can take it out; the amount to bill is worked out elsewhere.
create table if not exists zt_work_slips (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  project_id uuid references zt_projects(id) on delete set null,
  -- counts up for each company
  no int not null check (no > 0),
  date date not null,
  -- as the customer saw it: project, customer, work, material and hours do not change with the project
  sheet jsonb not null,
  signer text,
  -- the lines of the signature in a field of 600 by 200
  strokes jsonb,
  signed_at timestamptz,
  billed_on date,
  -- one form sent twice after a lost answer is one slip
  request uuid,
  created_at timestamptz not null default now(),
  check ((strokes is null) = (signed_at is null) and (strokes is null) = (signer is null))
);
create unique index if not exists zt_work_slips_no_idx on zt_work_slips (org_id, no);
create unique index if not exists zt_work_slips_request_idx on zt_work_slips (user_id, request);
create index if not exists zt_work_slips_project_idx on zt_work_slips (project_id, date);
create index if not exists zt_work_slips_open_idx on zt_work_slips (org_id, date) where billed_on is null;

do $$
begin
  alter table zt_work_slips enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_work_slips from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_work_slips from authenticated; end if;
end $$;
