-- The number a person can be called at when a shift needs somebody. Voluntary.
alter table zt_users add column if not exists phone text;
