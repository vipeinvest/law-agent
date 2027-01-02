-- A notice that asks one person to take old vacation: the year with whose end the days can lapse, and how many they were.
-- It is kept with the records of that year, because it shows that the person was told.
alter table zt_notices add column if not exists vacation_year int;
alter table zt_notices add column if not exists vacation_days numeric(6,2);
create index if not exists zt_notices_vacation_idx on zt_notices (org_id, vacation_year) where vacation_year is not null;
-- told on paper, because the app cannot reach them; never shown as a notice
alter table zt_notices add column if not exists vacation_written boolean not null default false;
