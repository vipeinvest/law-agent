#!/usr/bin/env bash
# Runs on the server: the wanted branch of Fairhours in a folder of its own, reached as /opt/zeitly.
# /opt/law-agent belongs to another service that pulls `main` there, so it must not be switched to another branch.
#   REF=main bash checkout.sh
set -euo pipefail
: "${REF:?branch}"
SRC=${SRC:-/opt/fairhours} LINK=${LINK:-/opt/zeitly} REPO=${REPO:-https://github.com/vipeinvest/law-agent.git}
[ -d "$SRC/.git" ] || git clone -q --filter=blob:none "$REPO" "$SRC"
git -C "$SRC" fetch -q origin "$REF"
[ -z "$(git -C "$SRC" status --porcelain --untracked-files=no)" ] || { echo "In $SRC wurden Dateien von Hand geändert. Nichts geändert."; exit 3; }
APP="$SRC/apps/zeitly"
# before anything moves: the running cron works with the files in there
git -C "$SRC" cat-file -e FETCH_HEAD:apps/zeitly/docker-compose.yml 2>/dev/null || { echo "In $REF gibt es Fairhours nicht. Nichts geändert."; exit 3; }
[ ! -d "$APP" ] || flock -n "$APP" true || { echo "Gerade läuft schon ein Update. Nichts geändert."; exit 3; }
git -C "$SRC" checkout -q --detach FETCH_HEAD
if [ -e "$LINK" ] && [ "$(readlink -f "$LINK")" != "$APP" ]; then
  # an installation from before: its settings move along, its folder stays
  if [ -f "$LINK/.env" ] && [ ! -f "$APP/.env" ]; then (umask 077; cp "$LINK/.env" "$APP/.env"); fi
  [ -L "$LINK" ] || { echo "$LINK ist ein Ordner und keine Verknüpfung. Bitte umbenennen, die Einstellungen (.env) sind schon übernommen."; exit 3; }
fi
ln -sfn "$APP" "$LINK"
echo "Fairhours $(git -C "$SRC" rev-parse --short HEAD) liegt in $APP"
