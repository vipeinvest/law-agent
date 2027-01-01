-- An absence can take some hours of one day: a doctor, rain, an early end as time off in lieu. It is stored as part of a
-- day (half_day), so everything that asks for whole days off leaves it out as before.
alter table zt_absences add column if not exists minutes integer;
alter table zt_absences drop constraint if exists zt_absences_minutes_check;
alter table zt_absences add constraint zt_absences_minutes_check check (minutes is null or (half_day and date_from = date_to and minutes between 1 and 1440));
