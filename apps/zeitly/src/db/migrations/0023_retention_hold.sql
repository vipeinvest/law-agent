-- Why the records of a person must not be deleted yet, e.g. a pending court case. Empty: the usual periods apply.
alter table zt_users add column if not exists retention_hold text;
