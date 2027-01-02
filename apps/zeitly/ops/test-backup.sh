#!/usr/bin/env bash
# Backup and restore as on the server: the cron container of docker-compose.yml against a Postgres 17. Used by CI; needs Docker and pnpm install.
# Works in a compose project and an .env of its own and touches neither a running installation nor its volumes.
set -euo pipefail
cd "$(dirname "$0")/.."
P=zeitly-backup-test
TMP=$(mktemp -d)
printf 'services:\n  cron:\n    env_file: !override %s/env\n%s' "$TMP" "${CRON_IMAGE:+    image: $CRON_IMAGE
}" > "$TMP/compose.yml" # CRON_IMAGE: a stand-in with the tools in it, where the Alpine packages cannot be reached
compose() { docker compose -p $P -f docker-compose.yml -f "$TMP/compose.yml" "$@"; }
tidy() { docker rm -fv $P-db; compose down -v; docker network rm ${P}_internal; rm -rf "$TMP"; }
trap 'code=$?; tidy >/dev/null 2>&1 || true; exit $code' EXIT
URL=postgres://postgres:x@$P-db:5432
printf 'DATABASE_URL=%s/postgres\nBACKUP_PASSPHRASE=%s\n' "$URL" "'a \"strange\" \$pass phrase'" > "$TMP/env"
docker network create --label com.docker.compose.project=$P --label com.docker.compose.network=internal ${P}_internal >/dev/null
docker run -d --name $P-db --network ${P}_internal -e POSTGRES_PASSWORD=x -p 127.0.0.1:55499:5432 postgres:17-alpine >/dev/null
sql() { docker exec -i $P-db psql -h 127.0.0.1 -U postgres -XAtq -v ON_ERROR_STOP=1 -d "$1" -c "$2"; }
for _ in $(seq 60); do sql postgres 'select 1' >/dev/null 2>&1 && break; sleep 1; done
sql postgres 'create role anon; create role authenticated;'
cron() { compose run --rm -T "$@"; }
# fails "what it must say" command…
fails() {
  local says=$1 out; shift
  if out=$(cron "$@" 2>&1); then echo "should have failed: $*"; exit 1; fi
  grep -q "$says" <<< "$out" || { echo "$out"; echo "did not say: $says"; exit 1; }
}

echo '— a backup of a database that has nothing to save fails and leaves no file'
fails 'backup FAILED' cron sh /ops/backup.sh
[ -z "$(cron cron ls /backups)" ]

ZEITLY_TEST_FILL=postgres://postgres:x@127.0.0.1:55499/postgres npx vitest run tests/db/backup-fill.test.ts
cron cron sh /ops/backup.sh
FILE=$(cron cron sh -c 'ls /backups/*.gpg')
[ "$(sql postgres "select count(*) from zt_jobs where name = 'backup'")" = 1 ]

echo '— the wrong passphrase, then into an empty database, over one with companies only on request'
sql postgres 'create database empty'
fails 'not complete' -e BACKUP_PASSPHRASE=wrong cron sh /ops/restore.sh "$FILE" "$URL/empty"
cron cron sh /ops/restore.sh "$FILE" "$URL/empty"
fails 'already has companies' cron sh /ops/restore.sh "$FILE" "$URL/empty"
sql empty "update zt_users set name = 'changed'"
cron -e RESTORE_REPLACE=1 cron sh /ops/restore.sh "$FILE" "$URL/empty"

echo '— every row, table, function and trigger is the same'
state() { sql "$1" "select c.relname, (xpath('/row/h/text()', query_to_xml(format('select md5(coalesce(string_agg(t::text, chr(10) order by t::text), '''')) as h from %I t', c.relname), false, true, '')))[1] from pg_class c where relnamespace = 'public'::regnamespace and relkind = 'r' and relname <> 'zt_jobs' order by 1; select tgname, tgrelid::regclass from pg_trigger where not tgisinternal order by 1; select proname, md5(prosrc) from pg_proc where proname like 'zt%' order by 1; select indexdef from pg_indexes where schemaname = 'public' order by 1; select conname, pg_get_constraintdef(oid) from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2; select relname, relrowsecurity from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' order by 1; select relname from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r' and has_table_privilege('anon', oid, 'select')"; }
state postgres > "$TMP/a"; state empty > "$TMP/b"
diff "$TMP/a" "$TMP/b" && [ "$(wc -l < "$TMP/a")" -gt 200 ]
ZEITLY_TEST_RESTORED=postgres://postgres:x@127.0.0.1:55499/empty npx vitest run tests/db/backup-fill.test.ts
echo "backup and restore ok ($(wc -l < "$TMP/a") facts compared)"
