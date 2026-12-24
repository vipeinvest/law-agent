-- Fairhours schema v3: approved months keep their approved figures.

-- Full month as approved (days, entries, contract, rules, names, project labels). Approved and exported months
-- are shown and exported from here only. Months approved before this column existed are filled in by
-- src/lib/period-backfill.ts, which is safe to run repeatedly and on several replicas.
alter table zt_periods add column if not exists snapshot jsonb;

-- Who submitted the month: the employee (= confirmation of the records) or a manager on their behalf.
-- Stays null when a month was approved without a submission, or when the submitter is not on record.
alter table zt_periods add column if not exists submitted_by uuid references zt_users(id) on delete set null;

-- Existing months: take the submitter from the audit log.
update zt_periods p set submitted_by = l.actor_id
  from (select distinct on (entity_id) entity_id, actor_id from zt_audit_log where entity = 'period' and action = 'period.submit' and entity_id is not null order by entity_id, at desc, id desc) l
 where l.entity_id = p.id::text and p.submitted_at is not null and p.submitted_by is null
   and exists (select 1 from zt_users u where u.id = l.actor_id);

-- A month that was approved without a submission carries no submission date. The audit log tells: the month was
-- created by an approval, or reopened, and nobody has submitted it since.
update zt_periods p set submitted_at = null, submitted_ip = null, submitted_by = null
 where p.submitted_at is not null and p.status <> 'submitted'
   and exists (
     select 1 from zt_audit_log a
      where a.entity = 'period' and a.entity_id = p.id::text
        and (a.action = 'period.reopen' or (a.action = 'period.approve' and a.before is null))
        and not exists (select 1 from zt_audit_log b where b.entity = 'period' and b.entity_id = a.entity_id and b.action = 'period.submit' and b.at > a.at));

-- An approval belongs to the approved figures only; months that are open again carry none.
update zt_periods set approved_by = null, approved_at = null, exported_at = null
 where status not in ('approved','exported') and (approved_by is not null or approved_at is not null or exported_at is not null);
