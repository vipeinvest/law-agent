-- What a correction was proposed for. Without days it says that somebody decided to change nothing.
alter table zt_vacation_bookings add column if not exists reason text check (reason in ('workdays','unpaid'));
