#!/usr/bin/env bash
# Zero-downtime-ish deploy on the Traefik VPS (two web replicas, rolling restart).
# Usage: ssh vps 'cd /opt/zeitly && ./ops/deploy.sh'   (first time: see ops/RUNBOOK.md)
set -euo pipefail
cd "$(dirname "$0")/.."
git pull --ff-only
export GIT_SHA=$(git rev-parse --short HEAD)
docker compose build --pull web
docker compose up -d --no-deps --scale web=2 web
docker compose up -d --force-recreate cron # reads its times and scripts at the start
sleep 5
docker compose ps
HEALTH=$(curl -fsS "https://${ZEITLY_HOST:-fairhours.malelu.io}/api/health")
echo "$HEALTH" && echo "deploy $GIT_SHA ok"
case "$HEALTH" in *'"warnings":[]'*) ;; *) echo "NOTE: see \"warnings\" above and ops/RUNBOOK.md section 6" ;; esac
docker image prune -f >/dev/null
