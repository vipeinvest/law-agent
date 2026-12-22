#!/usr/bin/env bash
# Bringt den Vermögenscheck vom eigenen Rechner aus auf den Server, mit dem dort vorhandenen SSH-Schlüssel.
#
#   VPS_HOST=<IP> VPS_KEY=~/.ssh/<schluessel> bash ops/online.sh <voller Commit-Hash>
#
# Der Server lädt genau diesen Commit aus dem öffentlichen Repository, baut das Image und startet den
# Container "familyoffice-web" hinter dem vorhandenen Traefik. Andere Container bleiben unberührt.
# Startet er nicht oder findet Traefik ihn nicht, läuft danach wieder der vorige Stand.
set -euo pipefail
: "${VPS_HOST:?IP oder Name des Servers}" "${VPS_KEY:?Pfad zum SSH-Schlüssel}"
SHA="${1:?voller Commit-Hash}"; DOMAIN="${FAMILYOFFICE_HOST:-familyofficehnw.malelu.io}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "Bitte den vollen Commit-Hash angeben (40 Zeichen)."; exit 2; }
[[ "$DOMAIN" =~ ^[a-z0-9.-]+$ ]] || { echo "Ungültige Domain."; exit 2; }

ssh -i "$VPS_KEY" -o IdentitiesOnly=yes -o ConnectTimeout=20 "${VPS_USER:-root}@$VPS_HOST" SHA="$SHA" DOMAIN="$DOMAIN" bash -s <<'R'
set -euo pipefail
N=familyoffice-web; ALT=familyoffice-vorher; BILD="familyoffice:${SHA:0:12}"
da() { docker container inspect "$1" >/dev/null 2>&1; }

T="$(docker ps --format '{{.ID}} {{.Image}}' | awk 'tolower($2) ~ /traefik/ {print $1; exit}')"
[ -n "$T" ] || { echo "Kein laufender Traefik gefunden. Nichts geändert."; exit 3; }
if [ "$(docker inspect -f '{{.HostConfig.NetworkMode}}' "$T")" = host ]; then NETZ=bridge
else NETZ="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}}{{"\n"}}{{end}}' "$T" | head -1)"; fi
for c in $(docker ps -q); do
  [ "$(docker inspect -f '{{.Name}}' "$c")" = "/$N" ] && continue
  if docker inspect -f '{{json .Config.Labels}}' "$c" | grep -qF "$DOMAIN"; then
    echo "Ein anderer Container bedient $DOMAIN schon: $(docker inspect -f '{{.Name}}' "$c"). Nichts geändert."; exit 4; fi
done

O="$(mktemp -d)"; trap 'rm -rf "$O"' EXIT
curl -fsSL "https://codeload.github.com/vipeinvest/law-agent/tar.gz/$SHA" | tar xz -C "$O" --strip-components=1
docker build -q --build-arg GIT_SHA="${SHA:0:12}" -t "$BILD" "$O/apps/familyoffice"

if da "$ALT"; then docker rm -f "$ALT" >/dev/null; fi
if da "$N"; then docker stop "$N" >/dev/null; docker rename "$N" "$ALT"; fi
zurueck() {
  echo "$1"; docker logs --tail 30 "$N" 2>&1 || true
  if da "$N"; then docker rm -f "$N" >/dev/null; fi
  if da "$ALT"; then docker rename "$ALT" "$N"; docker start "$N" >/dev/null; echo "Der vorige Stand läuft wieder."; fi
  exit 1
}
docker run -d --name "$N" --restart unless-stopped --network "$NETZ" --read-only --tmpfs /tmp:size=16m \
  --memory 64m --pids-limit 64 --cap-drop ALL --security-opt no-new-privileges \
  --label traefik.enable=true --label "traefik.docker.network=$NETZ" \
  --label "traefik.http.routers.familyoffice.rule=Host(\`$DOMAIN\`)" \
  --label traefik.http.routers.familyoffice.entrypoints=websecure \
  --label traefik.http.routers.familyoffice.tls=true \
  --label traefik.http.routers.familyoffice.tls.certresolver=letsencrypt \
  --label traefik.http.services.familyoffice.loadbalancer.server.port=8080 \
  "$BILD" >/dev/null || zurueck "Container lässt sich nicht starten."
S=; for _ in $(seq 1 30); do S="$(docker inspect -f '{{.State.Health.Status}}' "$N")"; [ "$S" = healthy ] && break; sleep 2; done
[ "$S" = healthy ] || zurueck "Container wird nicht gesund ($S)."
W=; for _ in $(seq 1 15); do
  if curl -fsSk --max-time 5 --resolve "$DOMAIN:443:127.0.0.1" "https://$DOMAIN/health" 2>/dev/null | grep -q '"app":"familyoffice"'; then W=ja; break; fi; sleep 2; done
[ "$W" = ja ] || zurueck "Traefik leitet $DOMAIN nicht weiter."
echo "Auf dem Server läuft $BILD, Traefik leitet $DOMAIN weiter."
R

if curl -fsS --max-time 20 --retry 12 --retry-delay 5 --retry-all-errors "https://$DOMAIN/health" 2>/dev/null; then echo "Online: https://$DOMAIN/"
else echo "Der Server ist bereit, aber https://$DOMAIN/ ist öffentlich noch nicht erreichbar. Fehlt der DNS-Eintrag $DOMAIN?"; exit 5; fi
