-- Travel without driving (as a passenger, by train) is time of its own kind: the limits of a day and a week do not hold it (§ 20b AZG).
alter table zt_time_entries drop constraint if exists zt_time_entries_type_check;
alter table zt_time_entries add constraint zt_time_entries_type_check check (type in ('work','travel','ride','oncall'));
