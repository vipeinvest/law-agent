#!/bin/sh
# Logical backup of the zt_* tables and functions (Supabase/Postgres) – encrypted with BACKUP_PASSPHRASE, 30-day retention,
# optional off-site copy via rclone remote (BACKUP_RCLONE_REMOTE, e.g. "hetzner-storagebox:zeitly").
# A file gets its name only after it was read back whole; a failed run ends with an error and removes no older backup.
set -eu
umask 077
: "${BACKUP_PASSPHRASE:?BACKUP_PASSPHRASE missing}"
DB=${BACKUP_DATABASE_URL:-${DATABASE_URL:?DATABASE_URL missing}}
# pg_dump needs one session: on the shared pooler of Supabase that is port 5432, the app itself uses 6543
DB=$(printf %s "$DB" | sed 's#\(\.pooler\.supabase\.com\):6543#\1:5432#')
DIR=${BACKUP_DIR:-/backups}
OUT="$DIR/zeitly-$(date +%Y%m%d-%H%M%S).sql.gz.gpg"
PART="$OUT.part"
mkdir -p "$DIR"
trap 'code=$?; rm -f "$PART" "$PART.failed"; [ $code = 0 ] || echo "$(date -Iseconds) backup FAILED"' EXIT
secret() { gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 "$@" 3<<EOF
$BACKUP_PASSPHRASE
EOF
}
{
  # pg_dump of single tables leaves the functions out that their triggers call
  {
    echo 'set check_function_bodies = off;'
    psql "$DB" -XAt -v ON_ERROR_STOP=1 -c "select pg_get_functiondef(p.oid) || ';' from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'zt\\_%'" &&
      pg_dump "$DB" --no-owner --no-privileges -t 'public.zt_*'
  } || : > "$PART.failed" # a pipe only tells how its last command ended
} | gzip -9 | secret --symmetric --cipher-algo AES256 -o "$PART"
[ ! -e "$PART.failed" ]
# read back: decrypted, unpacked, dumped to the end, and with the tables that matter
secret --decrypt "$PART" | gunzip | awk '/^-- PostgreSQL database dump complete/ { end = 1 } /^COPY public\.zt_(orgs|users|time_entries|periods) / { n++ } END { exit !(end && n == 4) }'
mv "$PART" "$OUT"
echo "$(date -Iseconds) backup ok $OUT ($(stat -c %s "$OUT") bytes)"
find "$DIR" -name 'zeitly-*.sql.gz.gpg*' -mtime +28 -delete # gone 30 days after a deletion at the latest
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ]; then
  rclone copy "$OUT" "$BACKUP_RCLONE_REMOTE" # a copy that was asked for and fails is a failed run
  echo "$(date -Iseconds) offsite copy ok"
fi
# /api/health and the operator's mail warn when this gets old
psql "$DB" -Xq -v ON_ERROR_STOP=1 -c "insert into zt_jobs (name) values ('backup') on conflict (name) do update set ok_at = now()"
if [ -n "${BACKUP_HEALTHCHECK_URL:-}" ]; then curl -fsS -m 10 "$BACKUP_HEALTHCHECK_URL" >/dev/null || true; fi
