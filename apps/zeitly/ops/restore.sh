#!/bin/sh
# Restore test / disaster recovery: ops/restore.sh /backups/zeitly-YYYYMMDD-HHMMSS.sql.gz.gpg "$TARGET_DATABASE_URL"
# TARGET: an empty database, or one where the app has started and nobody has worked yet. All or nothing, in one transaction.
# RESTORE_REPLACE=1 replaces a database that has companies in it: what it holds now is lost.
set -eu
umask 077
FILE=${1:?backup file}; DB=${2:?target DATABASE_URL}
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE missing}"
DB=$(printf %s "$DB" | sed 's#\(\.pooler\.supabase\.com\):6543#\1:5432#')
SQL=$(mktemp); trap 'rm -f "$SQL"' EXIT
q() { psql "$DB" -XAtq -v ON_ERROR_STOP=1 "$@"; }
if [ "$(q -c "select to_regclass('public.zt_orgs') is not null")" = t ] && [ "$(q -c 'select exists (select 1 from public.zt_orgs)')" = t ] && [ "${RESTORE_REPLACE:-}" != 1 ]; then
  echo "The target already has companies. Use another database, or RESTORE_REPLACE=1 to replace them." >&2
  exit 1
fi
gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$FILE" 3<<EOF | gunzip > "$SQL" || true
$BACKUP_PASSPHRASE
EOF
grep -q '^-- PostgreSQL database dump complete' "$SQL" || { echo "The backup is not complete, or the passphrase is another one." >&2; exit 1; }
{
  cat <<'EOF'
set client_min_messages = warning;
do $$ declare x record; begin
  for x in select c.oid::regclass as name from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'zt\_%' loop execute 'drop table ' || x.name || ' cascade'; end loop;
  for x in select p.oid::regprocedure as name from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'zt\_%' loop execute 'drop function ' || x.name; end loop;
end $$;
EOF
  cat "$SQL"
  # the backup carries no privileges: keep the browser roles of Supabase out, as the migrations do
  cat <<'EOF'
do $$ declare x record; begin
  for x in select c.oid::regclass as name, r.rolname from pg_class c, pg_roles r where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname like 'zt\_%' and r.rolname in ('anon', 'authenticated') loop execute 'revoke all on ' || x.name || ' from ' || x.rolname; end loop;
end $$;
EOF
} | q --single-transaction -f - >/dev/null
echo "restore ok: $(q -c 'select count(*) from public.zt_orgs') companies, $(q -c 'select count(*) from public.zt_users') people, $(q -c 'select count(*) from public.zt_time_entries') bookings"
