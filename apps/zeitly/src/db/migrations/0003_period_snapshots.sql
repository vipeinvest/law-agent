-- Fairhours schema v3: approved months keep their approved figures.

-- Full month as approved (days, entries, contract, rules, names, project labels). Approved and exported months
-- are shown and exported from here only. Months approved before this column existed are filled in by
-- src/lib/period-backfill.ts, which is safe to run repeatedly and on several replicas.
alter table zt_periods add column if not exists snapshot jsonb;

-- Who submitted the month: the employee (= confirmation of the records) or a manager on their behalf.
alter table zt_periods add column if not exists submitted_by uuid references zt_users(id) on delete set null;

-- An approval belongs to the approved figures only; months that are open again carry none.
update zt_periods set approved_by = null, approved_at = null, exported_at = null
 where status not in ('approved','exported') and (approved_by is not null or approved_at is not null or exported_at is not null);
