-- Cleaning and care of a building is sold by the month: what the customer pays for it, without tax, and the hours it was worked out with.
alter table zt_projects add column if not exists monthly_price numeric(10,2) check (monthly_price >= 0);
alter table zt_projects add column if not exists planned_minutes int check (planned_minutes >= 0);
