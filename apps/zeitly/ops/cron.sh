#!/bin/sh
# Start of the cron container: tools, times, then the clock. With arguments it runs these instead: sh /ops/cron.sh sh /ops/backup.sh
set -eu
command -v gpg >/dev/null && command -v curl >/dev/null || apk add --no-cache curl gnupg tzdata >/dev/null
if [ -n "${BACKUP_RCLONE_REMOTE:-}" ] && ! command -v rclone >/dev/null; then apk add --no-cache rclone >/dev/null || echo "rclone could not be installed: no off-site copies"; fi
[ $# = 0 ] || exec "$@"
cat > /etc/crontabs/root <<'EOF'
15 2 * * * /bin/sh /ops/backup.sh >> /backups/backup.log 2>&1
45 3 * * * /bin/sh /ops/housekeeping.sh >> /backups/housekeeping.log 2>&1
50 6 * * * /bin/sh /ops/reminders.sh >> /backups/reminders.log 2>&1
*/5 * * * * /bin/sh /ops/late.sh >> /backups/late.log 2>&1
EOF
exec crond -f -l 6
