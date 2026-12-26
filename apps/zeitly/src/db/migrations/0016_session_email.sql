-- the mailbox that was confirmed with the login code; somebody with several companies changes between them with it
alter table zt_sessions add column if not exists email text;
