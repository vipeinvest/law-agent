-- A company on trial orders in the app; the operator confirms by switching it to a contract.
create table if not exists zt_orders (
  -- one per company: until it is confirmed, sending it again corrects it
  org_id uuid primary key references zt_orgs(id) on delete cascade,
  company text not null,
  address text not null,
  uid_number text,
  billing_email text not null,
  -- who ordered, also after that account is gone
  ordered_by text not null,
  -- as shown when it was ordered
  price_text text not null,
  terms_version text not null,
  people int not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  confirmed_at timestamptz,
  -- empty as long as the operator has not got the mail about it, as it stands now
  operator_told_at timestamptz
);
-- the end of the trial that the owner, or with an order the operator, was told about
alter table zt_orgs add column if not exists trial_soon_told timestamptz;
alter table zt_orgs add column if not exists trial_over_told timestamptz;

do $$
begin
  alter table zt_orders enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_orders from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_orders from authenticated; end if;
end $$;
