-- the place that a shared tablet stands at
alter table zt_tablets add column if not exists location text;
