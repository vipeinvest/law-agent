#!/usr/bin/env bash
# The version in this checkout goes online: backup, build, start it beside the running one, change over once it is
# healthy. If it does not get healthy, the running one stays and the new one is removed again.
#   from the own computer: ops/online.sh   ·   on the server, also after a change in .env: bash /opt/zeitly/ops/deploy.sh
# SCALE=2 number of web containers · SKIP_BACKUP=1 · HEALTH_TRIES=60 (every 2 s) · SETTLE=20 seconds for Traefik to notice
set -euo pipefail

main() { # read as a whole before it runs: a new checkout may change this file
  cd "$(dirname "$0")/.."
  exec 9<.; flock -n 9 || { echo "Another deploy is running. Nothing changed."; exit 3; }
  local scale=${SCALE:-2} tries=${HEALTH_TRIES:-60} settle=${SETTLE:-20}
  [ -f .env ] || { echo "No .env here. First: ops/setup-env.sh"; exit 2; }
  GIT_SHA=$(git rev-parse --short HEAD); export GIT_SHA # the image is named after it
  local host; host=$(sed -n 's/^ZEITLY_HOST=//p' .env | tail -1); host=${host:-fairhours.malelu.io}
  docker network inspect traefik >/dev/null || { echo "Docker network \"traefik\" is missing: Traefik has to run in it, see ops/RUNBOOK.md section 2. Nothing changed."; exit 3; }

  # a new version may change the tables, so what is there is saved first
  if [ -n "${SKIP_BACKUP:-}" ]; then echo "No backup, as wanted."
  elif [ -n "$(docker compose ps -aq web)" ] || grep -q '^ZEITLY_RUNNING=.' .env; then backup || { echo "The backup failed, see above. Nothing changed. Without a backup: SKIP_BACKUP=1"; exit 4; }
  else echo "First start, nothing to save yet."; fi

  docker compose build --pull web
  local old new id n=0 count healthy=0
  # stopped by hand, or could not be started the last time: must not be started again beside the new ones
  docker compose ps -aq --status created --status exited --status dead web | xargs -r docker rm -f >/dev/null
  old=$(docker compose ps -aq web)
  count=$(printf '%s' "$old" | grep -c . || true)
  docker compose up -d --no-deps --no-recreate --scale web=$((count + scale)) web || true
  new=$(docker compose ps -aq web | grep -vxF -e "${old:-none}" || true)
  while [ "$n" -lt "$tries" ]; do
    n=$((n + 1)); healthy=0
    for id in $new; do [ "$(state "$id")" != healthy ] || healthy=$((healthy + 1)); done
    [ "$healthy" -lt "$scale" ] || break
    sleep 2
  done
  if [ "$healthy" -lt "$scale" ]; then
    for id in $new; do docker logs --tail 30 "$id" 2>&1 || true; docker rm -f "$id" >/dev/null || true; done
    if [ -n "$old" ]; then echo "Version $GIT_SHA did not get healthy and was removed. The version before still runs."; else echo "Version $GIT_SHA did not get healthy and was removed."; fi
    exit 5
  fi
  if [ -n "$old" ] && [ "$(routes $old)" != "$(routes $new)" ]; then
    echo "The address or another setting for Traefik has changed. It cannot serve both versions, so there is a gap of a few seconds."
  elif [ -n "$old" ]; then
    sleep "$settle" # Traefik has to know the new ones before the old ones go
    for id in $old; do docker exec "$id" touch /tmp/drain || true; done # /api/health says no from now on, everything else still answers
    sleep "$settle" # Traefik asks every 15 s and sends nothing more there
  fi
  [ -z "$old" ] || { docker stop -t 30 $old >/dev/null || true; docker rm -f $old >/dev/null; }
  # `docker compose up` by hand takes this version too, and not one that failed
  sed -i --follow-symlinks '/^ZEITLY_RUNNING=/d' .env; [ -z "$(tail -c1 .env)" ] || echo >> .env; echo "ZEITLY_RUNNING=$GIT_SHA" >> .env
  docker compose up -d --no-deps --force-recreate cron # reads its times and scripts at the start
  docker compose ps
  tidy_up
  local health
  for n in $(seq "${PUBLIC_TRIES:-7}"); do
    if health=$(curl -fsS --max-time 20 "https://$host/api/health"); then
      echo "$health"; echo "deploy $GIT_SHA ok"
      case "$health" in *'"warnings":[]'*) ;; *) echo "NOTE: see \"warnings\" above and ops/RUNBOOK.md section 6" ;; esac
      return
    fi
    sleep 5
  done
  echo "Version $GIT_SHA is healthy, but https://$host/ cannot be reached. Is the DNS record there?"; exit 6
}

# in the cron container, or in one of its kind if it does not run
backup() {
  if [ -n "$(docker compose ps -q --status running cron)" ]; then docker compose exec -T cron sh /ops/backup.sh </dev/null
  else docker compose run --rm -T --no-deps cron sh /ops/backup.sh </dev/null; fi
}
state() { docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1" 2>/dev/null || true; }
routes() { docker inspect -f '{{range $k, $v := .Config.Labels}}{{$k}}={{$v}}{{println}}{{end}}' "$@" | grep '^traefik' | sort -u || true; }
# this version and the four before it stay, only of this app
tidy_up() {
  docker image ls zeitly --format '{{.CreatedAt}}|{{.Repository}}:{{.Tag}}' | sort -r | tail -n +6 | cut -d'|' -f2 | xargs -r docker image rm >/dev/null 2>&1 || true
}

main "$@"; exit
