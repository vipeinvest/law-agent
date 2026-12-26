-- Places of work that a company names itself ("site:Werkstatt"). One table per migration, so that nobody who books meanwhile waits crosswise.
alter table zt_time_entries drop constraint if exists zt_time_entries_location_check;
alter table zt_time_entries add constraint zt_time_entries_location_check check (location in ('office','remote','field') or location like 'site:_%') not valid;
