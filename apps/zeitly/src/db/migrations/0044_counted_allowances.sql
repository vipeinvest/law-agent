-- Items that were counted from the records name the allowance they came from, so that a new name or unit does not count them again.
alter table zt_pay_items add column if not exists allowance uuid;

-- Which department somebody belonged to before, each with the day from which it was over: an allowance for one
-- department follows the days on which people were in it. Written here, as people change departments in several places.
alter table zt_users add column if not exists department_since date;
alter table zt_users add column if not exists department_history jsonb not null default '[]'::jsonb;

create or replace function zt_keep_department() returns trigger language plpgsql set search_path = '' as $$
declare
  today date := (now() at time zone 'Europe/Vienna')::date;
begin
  -- one that was chosen today was a slip, or there was none
  if old.department_id is not null and coalesce(old.department_since, (old.created_at at time zone 'Europe/Vienna')::date) < today then
    new.department_history := coalesce(old.department_history, '[]'::jsonb) || jsonb_build_object('id', old.department_id, 'until', today);
  end if;
  new.department_since := today;
  return new;
end $$;
drop trigger if exists zt_users_department on zt_users;
create trigger zt_users_department before update of department_id on zt_users for each row
  when (old.department_id is distinct from new.department_id and new.deleted_at is null) execute function zt_keep_department();
