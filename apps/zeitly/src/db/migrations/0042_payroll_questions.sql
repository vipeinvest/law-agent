-- What payroll wants to know about a month, with the answer of the company.
create table if not exists zt_payroll_questions (
  id uuid primary key default gen_random_uuid(),
  org_id uuid not null references zt_orgs(id) on delete cascade,
  -- null: about the month as a whole
  user_id uuid references zt_users(id) on delete cascade,
  year int not null,
  month int not null check (month between 1 and 12),
  question text not null,
  created_at timestamptz not null default now(),
  created_by uuid references zt_users(id) on delete set null,
  answer text,
  answered_at timestamptz,
  answered_by uuid references zt_users(id) on delete set null,
  -- a mail said that there is a question, or an answer
  told_at timestamptz,
  answer_told_at timestamptz,
  -- one form sent twice after a lost answer is one question
  request uuid
);
create index if not exists zt_payroll_questions_org_idx on zt_payroll_questions (org_id, year, month);
create index if not exists zt_payroll_questions_user_idx on zt_payroll_questions (user_id);
create unique index if not exists zt_payroll_questions_request_idx on zt_payroll_questions (org_id, request);

do $$
begin
  alter table zt_payroll_questions enable row level security;
  if exists (select 1 from pg_roles where rolname = 'anon') then revoke all on zt_payroll_questions from anon; end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then revoke all on zt_payroll_questions from authenticated; end if;
end $$;
