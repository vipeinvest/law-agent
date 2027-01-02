-- Shifts that are planned before anybody is assigned: no person yet, at most the department they are meant for. They stay
-- a draft nobody but the managers sees until somebody has them.
alter table zt_shifts alter column user_id drop not null;
alter table zt_shifts add column if not exists department_id uuid references zt_departments(id) on delete set null;
alter table zt_shifts drop constraint if exists zt_shifts_open_check;
alter table zt_shifts add constraint zt_shifts_open_check check (user_id is not null or (status = 'draft' and published is null and not removed and adopted_entry_id is null)) not valid;
create index if not exists zt_shifts_open_idx on zt_shifts (org_id, date) where user_id is null;
