-- What people paid out of their own pocket for the company, with a photo or a PDF of the receipt.
create table if not exists zt_expenses (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  user_id uuid not null references zt_users(id) on delete cascade,
  date date not null,
  kind text not null check (kind in ('material','travel','parking','lodging','food','other')),
  purpose text not null,
  amount numeric(8,2) not null check (amount > 0),
  -- the receipt; all null without one
  mime text check (mime in ('image/jpeg','image/png','image/webp','application/pdf')),
  size_bytes int check (size_bytes > 0 and size_bytes <= 8388608),
  sha256 text,
  content bytea,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- one form saved twice after a lost answer is one expense
  request uuid,
  -- turned down, with the reason
  refused text,
  -- paid with this item; when it is taken out again, the expense is open
  pay_item uuid references zt_pay_items(id) on delete set null,
  -- or given back in cash or by bank transfer
  settled_on date,
  check (pay_item is null or settled_on is null),
  check ((content is null) = (mime is null) and (content is null) = (sha256 is null) and (content is null) = (size_bytes is null))
);
create index if not exists zt_expenses_user_idx on zt_expenses (user_id, date);
create index if not exists zt_expenses_org_idx on zt_expenses (org_id, date);
create index if not exists zt_expenses_pay_item_idx on zt_expenses (pay_item) where pay_item is not null;
create index if not exists zt_expenses_receipt_idx on zt_expenses (org_id, sha256) where sha256 is not null;
create unique index if not exists zt_expenses_request_idx on zt_expenses (user_id, request);

do $$
begin
  alter table zt_expenses enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_expenses from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_expenses from authenticated; end if;
end $$;
