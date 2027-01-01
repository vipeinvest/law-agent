-- Hours lost to the weather on building sites are an absence of their own, with the site they belong to.
alter table zt_absences drop constraint if exists zt_absences_type_check;
alter table zt_absences add constraint zt_absences_type_check check (type in ('vacation','sick','time_comp','special_leave','care_leave','training','unpaid','bad_weather','other'));
alter table zt_absences add column if not exists project_id uuid references zt_projects(id) on delete set null;
create index if not exists zt_absences_weather_idx on zt_absences (org_id, date_from) where type = 'bad_weather';
