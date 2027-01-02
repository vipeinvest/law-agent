-- Some customers pay less for an apprentice or helper, and another price for the way. Empty: the rate of the project.
alter table zt_projects add column if not exists helper_rate numeric(8,2) check (helper_rate >= 0);
alter table zt_projects add column if not exists travel_rate numeric(8,2) check (travel_rate >= 0);
