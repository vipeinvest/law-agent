-- The same day off every week, such as vocational school: one entry for each day, held together so that it can be ended at once.
alter table zt_absences add column if not exists series uuid;
