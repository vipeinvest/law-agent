-- Vacation entered for many people at once: one id for all of it, so it can be shown and taken back as a whole.
alter table zt_absences add column if not exists batch uuid;
create index if not exists zt_absences_batch_idx on zt_absences (org_id, batch) where batch is not null;
