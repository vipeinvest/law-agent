-- The employee's confirmation of a month that was approved without one, or changed since.
-- It belongs to one approval: approved anew, the month has to be confirmed anew.
alter table zt_periods add column if not exists countersigned_at timestamptz;
alter table zt_periods add column if not exists countersigned_ip text;
alter table zt_periods add column if not exists countersigned_approval timestamptz;
