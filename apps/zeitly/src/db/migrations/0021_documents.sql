-- Documents given to a person: payslips, yearly wage statements, others. Not in zt_files, which holds what people hand in.
create table if not exists zt_documents (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  kind text not null check (kind in ('payslip','annual','other')),
  title text not null,
  -- payslip: first of the month; annual: first of January; other: null
  month date,
  size_bytes int not null check (size_bytes > 0 and size_bytes <= 10485760),
  content bytea not null,
  -- of the text of its pages, so the same one is there only once
  fingerprint text not null,
  created_by uuid references zt_users(id) on delete set null,
  created_at timestamptz not null default now(),
  -- when the person first opened it
  opened_at timestamptz,
  -- null = not asked for; 'open' until the mail is on its way
  mail text check (mail in ('open','sent','failed','limit'))
);
create unique index if not exists zt_documents_once_idx on zt_documents (user_id, fingerprint);
create index if not exists zt_documents_org_idx on zt_documents (org_id, created_at desc);

do $$
begin
  alter table zt_documents enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_documents from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_documents from authenticated; end if;
end $$;
