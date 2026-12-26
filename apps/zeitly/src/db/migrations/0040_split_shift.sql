-- A template can have a second part on the same day, as with a break of hours between lunch and dinner.
alter table zt_shift_templates add column if not exists second_start text;
alter table zt_shift_templates add column if not exists second_end text;
alter table zt_shift_templates add column if not exists second_break_minutes int not null default 0;
