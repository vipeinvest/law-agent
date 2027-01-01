-- Planning, engineering and building are sold as a whole: a fixed fee without tax, the hours it was worked out with, and those spent before they were kept here.
alter table zt_projects add column if not exists fixed_price numeric(12,2) check (fixed_price >= 0);
alter table zt_projects add column if not exists budget_minutes int check (budget_minutes >= 0);
alter table zt_projects add column if not exists prior_minutes int check (prior_minutes >= 0);
