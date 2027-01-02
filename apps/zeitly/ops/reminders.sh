#!/bin/sh
# Triggers the morning reminders about missing days, for companies that switched them on. Mails go out one by one.
set -eu
: "${CRON_SECRET:?CRON_SECRET missing}"
curl -fsS -m 3600 -X POST -H "Authorization: Bearer $CRON_SECRET" "http://web:3000/api/internal/reminders" && echo " $(date -Iseconds) reminders ok"
