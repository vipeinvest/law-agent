-- A month that is opened again loses its stored figures, whoever opens it. The version before the snapshots does not know
-- them: running next to this one during a deployment, or after a step back, it would approve anew and leave the old figures.
create or replace function zt_period_opened() returns trigger language plpgsql set search_path = pg_catalog as $$
begin
  new.snapshot := null;
  return new;
end $$;
drop trigger if exists zt_period_opened on zt_periods;
create trigger zt_period_opened before update of status on zt_periods for each row
  when (old.status in ('approved', 'exported') and new.status not in ('approved', 'exported'))
  execute function zt_period_opened();
