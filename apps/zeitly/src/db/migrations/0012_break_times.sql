-- When a break began and ended, not only how long it was. Bookings from before keep their minutes; null = times not known.
select pg_advisory_xact_lock(hashtext('zt_break_times'));

alter table zt_timers add column if not exists breaks jsonb not null default '[]'::jsonb;
alter table zt_time_entries add column if not exists breaks jsonb;
