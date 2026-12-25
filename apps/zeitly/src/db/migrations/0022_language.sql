-- The language a person reads the app in. Empty: not chosen yet, then the device decides, and German is the default.
alter table zt_users add column if not exists lang text check (lang in ('de','en','bks','tr','hu','ro'));
