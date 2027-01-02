-- The last valid day that people have had a mail about; another day after a renewal is worth another one.
alter table zt_user_qualifications add column if not exists told_until date;
