alter table zt_shifts drop constraint if exists zt_shifts_location_check;
alter table zt_shifts add constraint zt_shifts_location_check check (location in ('office','remote','field') or location like 'site:_%') not valid;
