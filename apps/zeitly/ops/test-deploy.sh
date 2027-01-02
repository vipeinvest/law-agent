#!/usr/bin/env bash
# The scripts of the server, tried in a compose project of their own with a small stand-in for the app: settings, first
# start, update without a gap (seen through a real Traefik), a changed address, a version that does not get healthy or
# cannot start, a backup that fails, `docker compose up` by hand. Used by CI; needs Docker.
set -euo pipefail
OPS=$(cd "$(dirname "$0")" && pwd)
P=zeitly-deploy-test
TMP=$(mktemp -d)
export COMPOSE_PROJECT_NAME=$P COMPOSE_FILE=docker-compose.yml:test.yml SETTLE=4 HEALTH_TRIES=15 PUBLIC_TRIES=1
tidy() { docker rm -fv $P-traefik; docker ps -aq --filter "label=com.docker.compose.project=$P" | xargs -r docker rm -fv; docker network rm ${P}_internal $P-edge; docker volume rm ${P}_zeitly-backups; docker image ls -q "$P" | sort -u | xargs -r docker image rm -f; rm -rf "$TMP"; }
trap 'code=$?; tidy >/dev/null 2>&1 || true; exit $code' EXIT
says() { grep -qF -- "$1" <<< "$OUT" || { echo "$OUT"; echo "did not say: $1"; exit 1; }; }
run() { local want=$1 code=0; shift; OUT=$("$@" 2>&1) || code=$?; [ "$code" = "$want" ] || { echo "$OUT"; echo "ended with $code instead of $want: $*"; exit 1; }; }
webs() { docker ps -q --filter "label=com.docker.compose.project=$P" --filter label=com.docker.compose.service=web | sort; }

echo '— the checkout gets a folder of its own; settings of an installation from before move along'
G=(git -c user.name=t -c user.email=t@example.com -c commit.gpgsign=false)
mkdir -p "$TMP/origin/apps/zeitly" "$TMP/old"; cp -r "$OPS" "$OPS"/../{docker-compose.yml,.env.example,.gitignore} "$TMP/origin/apps/zeitly/"
"${G[@]}" -C "$TMP/origin" init -q -b main; "${G[@]}" -C "$TMP/origin" add -A; "${G[@]}" -C "$TMP/origin" commit -qm 1
checkout() { env SRC="$TMP/src" LINK="$TMP/zeitly" REPO="file://$TMP/origin" REF="$1" bash "$OPS/checkout.sh"; }
echo 'APP_URL=https://before.example' > "$TMP/old/.env"; ln -s "$TMP/old" "$TMP/zeitly"
run 0 checkout main
APP=$TMP/zeitly; [ "$(readlink -f "$APP")" = "$TMP/src/apps/zeitly" ]
grep -q before.example "$APP/.env"; [ "$(stat -c %a "$APP/.env")" = 600 ]; [ -f "$TMP/old/.env" ]

echo '— settings: made once, never changed, secrets of their own, nothing half written'
run 0 bash "$APP/ops/setup-env.sh" < /dev/null; says 'bleibt, wie sie ist'; grep -q before.example "$APP/.env"; rm "$APP/.env"
run 2 bash "$APP/ops/setup-env.sh" <<< 'DATABASE_URL=postgresql://a:[YOUR-PASSWORD]@db.example:6543/postgres'
run 2 bash "$APP/ops/setup-env.sh" <<< 'DATABASE_URL=postgresql://a:b@db.example:6543/postgres'; says RESEND_API_KEY
[ ! -e "$APP/.env" ] && [ ! -e "$APP/.env.new" ]
run 0 bash "$APP/ops/setup-env.sh" <<< $'DATABASE_URL=postgresql://a:p$HOME#1@db.example:6543/postgres\nRESEND_API_KEY=re_test'
[ "$(stat -c %a "$APP/.env")" = 600 ]
[ "$(sed -n 's/^[A-Z]*_*SECRET=//p;s/^BACKUP_PASSPHRASE=//p' "$APP/.env" | awk 'length >= 48' | sort -u | wc -l)" = 4 ]

cat > "$APP/test.yml" <<Y
services:
  web:
    image: !override $P:$(sed -n 's/^ *image: zeitly://p' "$APP/docker-compose.yml")
    build: !override { context: ./stand-in }
    networks: !override [traefik, internal]
    labels: !override
      - traefik.enable=true
      - traefik.docker.network=$P-edge
      - traefik.http.routers.zeitly.rule=Host(\`\${ZEITLY_HOST}\`)
      - traefik.http.services.zeitly.loadbalancer.server.port=3000
      - traefik.http.services.zeitly.loadbalancer.healthcheck.path=/api/health
      - traefik.http.services.zeitly.loadbalancer.healthcheck.interval=1s
    healthcheck: { test: ['CMD', 'wget', '-qO-', 'http://127.0.0.1:3000/api/health'], interval: 1s, start_period: 1s }
  cron:
    image: $P-cron
    build: { context: ./stand-in }
    pull_policy: never
    volumes: !override ['./stand-in-ops:/ops:ro', 'zeitly-backups:/backups']
networks:
  traefik: { name: $P-edge }
Y
mkdir "$APP/stand-in" "$APP/stand-in-ops"
printf 'FROM busybox:musl\nCOPY v run.sh /\nRUN chmod +x /run.sh; [ $(cat /v) != broken ] || rm /run.sh\nCMD ["/run.sh"]\n' > "$APP/stand-in/Dockerfile"
cat > "$APP/stand-in/run.sh" <<'R'
#!/bin/sh
trap exit TERM
mkdir -p /www/api; cp /v /www/index.html; [ "$(cat /v)" = bad ] || echo ok > /www/api/health
httpd -f -p 3000 -h /www &
while sleep 0.2; do [ ! -e /tmp/drain ] || rm -f /www/api/health; done
R
printf '[ $# = 0 ] || exec "$@"\ntrap exit TERM\nsleep 3600 & wait\n' > "$APP/stand-in-ops/cron.sh"
echo 'echo saved; exit $(cat /ops/code)' > "$APP/stand-in-ops/backup.sh"; echo 0 > "$APP/stand-in-ops/code"
version() { echo "$1" > "$APP/stand-in/v"; "${G[@]}" -C "$TMP/src" add -A; "${G[@]}" -C "$TMP/src" commit -qm "$1"; }
sed -i 's/^ZEITLY_HOST=.*/ZEITLY_HOST=nowhere.invalid/' "$APP/.env"
sed -i 's/build --pull web/build web/' "$APP/ops/deploy.sh" # no newer base image here
version one

echo '— without the network of Traefik nothing starts'
run 3 bash "$APP/ops/deploy.sh"; [ -z "$(webs)" ]
docker network create $P-edge >/dev/null
sed -i "s/network inspect traefik/network inspect $P-edge/" "$APP/ops/deploy.sh"

echo '— a first version that does not get healthy leaves nothing behind'
version bad; run 5 bash "$APP/ops/deploy.sh"; says 'was removed.'; [ -z "$(webs)" ]
echo '— first start; the public address is missing and that is said'
docker build -q -t $P-cron "$APP/stand-in" >/dev/null
version one; run 6 bash "$APP/ops/deploy.sh"; says 'First start'; says 'Is the DNS record there?'
FIRST=$(webs); [ "$(wc -l <<< "$FIRST")" = 2 ]
[ "$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' "$(head -1 <<< "$FIRST")" | sed -n 's/^DATABASE_URL=//p')" = 'postgresql://a:p$HOME#1@db.example:6543/postgres' ]

echo '— a version that does not get healthy goes, the one before was never stopped'
SINCE=$(docker inspect -f '{{.State.StartedAt}}' $FIRST)
version bad; run 5 bash "$APP/ops/deploy.sh"; says 'saved'; says 'The version before still runs.'
[ "$(webs)" = "$FIRST" ] && [ "$(docker inspect -f '{{.State.StartedAt}}' $FIRST)" = "$SINCE" ]

echo '— no backup, no update'
version two; echo 1 > "$APP/stand-in-ops/code"
run 4 bash "$APP/ops/deploy.sh"; says 'Nothing changed'; [ "$(webs)" = "$FIRST" ]
docker compose --project-directory "$APP" -f "$APP/docker-compose.yml" -f "$APP/test.yml" stop cron 2>/dev/null
run 4 bash "$APP/ops/deploy.sh"; says 'saved'; [ "$(webs)" = "$FIRST" ] # nor when cron does not run
echo 0 > "$APP/stand-in-ops/code"

echo '— an update: at no moment fewer than two healthy ones, and nobody gets an error'
docker run -d --name $P-traefik --network $P-edge -p 127.0.0.1::80 -v /var/run/docker.sock:/var/run/docker.sock:ro traefik:v3.6 --providers.docker=true --providers.docker.exposedbydefault=false --providers.docker.network=$P-edge "--providers.docker.constraints=Label(\`com.docker.compose.project\`,\`$P\`)" --entrypoints.web.address=:80 >/dev/null
URL=http://$(docker port $P-traefik 80/tcp | head -1)/
ask() { curl -s -o /dev/null -m 5 -w '%{http_code}\n' -H "Host: ${1:-nowhere.invalid}" "$URL" || true; }
for _ in $(seq 60); do [ "$(ask)" != 200 ] || break; sleep 0.5; done; [ "$(ask)" = 200 ]
for i in 1 2 3 4; do (while [ ! -e "$TMP/done" ]; do ask; sleep 0.02; done) > "$TMP/answers.$i" & done
(while [ ! -e "$TMP/done" ]; do docker ps -q --filter "label=com.docker.compose.project=$P" --filter label=com.docker.compose.service=web --filter health=healthy | wc -l; sleep 0.2; done) > "$TMP/seen" &
run 6 bash "$APP/ops/deploy.sh"; touch "$TMP/done"; wait
SECOND=$(webs); [ "$(wc -l <<< "$SECOND")" = 2 ]; [ -z "$(comm -12 <(echo "$FIRST") <(echo "$SECOND"))" ]
for id in $SECOND; do [ "$(docker exec "$id" cat /v)" = two ]; done
[ "$(sort -n "$TMP/seen" | head -1)" -ge 2 ]
cat "$TMP"/answers.? | sort | uniq -c; [ "$(cat "$TMP"/answers.? | sort -u)" = 200 ]

echo '— `docker compose up` by hand keeps the version that runs, also after one that failed'
version bad; run 5 bash "$APP/ops/deploy.sh"
docker compose --project-directory "$APP" -f "$APP/docker-compose.yml" -f "$APP/test.yml" up -d --no-build web >/dev/null 2>&1
for id in $(webs); do [ "$(docker exec "$id" cat /v)" = two ]; done

echo '— one that cannot even start does not stand in the way of the next'
version broken; run 5 bash "$APP/ops/deploy.sh"; says 'The version before still runs.'; [ "$(webs | wc -l)" = 2 ]
echo '— another address: said, and changed over at once'
sed -i 's/^ZEITLY_HOST=.*/ZEITLY_HOST=elsewhere.invalid/' "$APP/.env"
version three; run 6 bash "$APP/ops/deploy.sh"; says 'a gap of a few seconds'
for _ in $(seq 20); do [ "$(ask elsewhere.invalid)" != 200 ] || break; sleep 0.5; done; [ "$(ask elsewhere.invalid)" = 200 ]
[ "$(webs | wc -l)" = 2 ]; for id in $(webs); do [ "$(docker exec "$id" cat /v)" = three ]; done
[ "$(grep -c '^ZEITLY_RUNNING=' "$APP/.env")" = 1 ]
echo '— a branch without the app changes nothing'
"${G[@]}" -C "$TMP/origin" checkout -q --orphan empty; "${G[@]}" -C "$TMP/origin" rm -rfq .; "${G[@]}" -C "$TMP/origin" commit -q --allow-empty -m e
run 3 checkout empty; says 'gibt es Fairhours nicht'; [ -f "$APP/ops/deploy.sh" ]
echo 'deploy ok'
