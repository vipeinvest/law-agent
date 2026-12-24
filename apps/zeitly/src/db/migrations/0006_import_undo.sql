-- Bookings know the import they came from, so that an import can be undone as a whole.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_import_undo'));

alter table zt_time_entries add column if not exists import_job_id uuid references zt_import_jobs(id) on delete set null;
create index if not exists zt_time_entries_import_idx on zt_time_entries (import_job_id) where import_job_id is not null;
alter table zt_import_jobs add column if not exists undone_at timestamptz;
