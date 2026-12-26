-- What an hour of a project costs the customer, without tax; for the list of hours that goes with the invoice.
alter table zt_projects add column if not exists hourly_rate numeric(8,2) check (hourly_rate >= 0);
