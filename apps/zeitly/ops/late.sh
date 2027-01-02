#!/bin/sh
# Tells people and their managers when nobody has clocked in for a shift that has begun, for companies that switched it on. Writes only when there was something.
set -eu
: "${CRON_SECRET:?CRON_SECRET missing}"
out=$(curl -fsS -m 280 -X POST -H "Authorization: Bearer $CRON_SECRET" "http://web:3000/api/internal/late")
case "$out" in '{"told":0,"failed":0}') ;; *) echo "$out $(date -Iseconds)" ;; esac
