-- Whether a company that registers works at weekends; decides what its first settings are.
alter table zt_signups add column if not exists weekend boolean not null default false;
