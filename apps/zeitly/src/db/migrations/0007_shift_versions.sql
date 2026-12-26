-- While a published shift is being changed or taken out, employees go on seeing the published version until the next
-- publication: `published` holds it, `removed` marks a shift that ends with that publication.
-- The lock lets a second app instance that starts at the same moment wait instead of failing.
select pg_advisory_xact_lock(hashtext('zt_shift_versions'));

alter table zt_shifts add column if not exists published jsonb;
alter table zt_shifts add column if not exists removed boolean not null default false;
