#!/usr/bin/env bash
# Bringt Fairhours vom eigenen Rechner aus auf den Server, beim ersten Mal und bei jedem Update.
#
#   VPS_HOST=<IP> VPS_KEY=~/.ssh/<schluessel> bash ops/online.sh [Branch]      (anderer SSH-Port: VPS_PORT=…)
#
# Beim ersten Mal fragt es nach der Datenbank-Adresse und dem Resend-Schlüssel, alle anderen Geheimnisse entstehen auf
# dem Server. Fairhours hat dort einen eigenen Ordner, andere Dienste bleiben unberührt. Bei einem Update läuft der
# vorige Stand weiter, bis der neue gesund ist.
set -euo pipefail
: "${VPS_HOST:?IP oder Name des Servers}" "${VPS_KEY:?Pfad zum SSH-Schlüssel}"
REF="${1:-main}"
[[ "$REF" =~ ^[A-Za-z0-9][A-Za-z0-9._/-]*$ ]] || { echo "Ungültiger Branch."; exit 2; }
server() { ssh -i "$VPS_KEY" -o IdentitiesOnly=yes -o ConnectTimeout=20 -p "${VPS_PORT:-22}" "${VPS_USER:-root}@$VPS_HOST" "$@"; }

server REF="$REF" bash -s < "$(dirname "$0")/checkout.sh"
if ! server test -f /opt/zeitly/.env; then
  DB="${DATABASE_URL:-}"; KEY="${RESEND_API_KEY:-}"
  [ -n "$DB" ] || { read -rsp "Datenbank-Adresse (Supabase → Connect → Transaction pooler, mit Passwort, wird nicht angezeigt): " DB </dev/tty; echo; }
  [ -n "$KEY" ] || { read -rsp "Resend-Schlüssel (beginnt mit re_, wird nicht angezeigt): " KEY </dev/tty; echo; }
  printf 'DATABASE_URL=%s\nRESEND_API_KEY=%s\nTRUSTED_PROXY_COUNT=%s\n' "$DB" "$KEY" "${TRUSTED_PROXY_COUNT:-1}" | server bash /opt/zeitly/ops/setup-env.sh
  echo "WICHTIG: Der Schlüssel für die Sicherungen steht nur auf dem Server. Bitte jetzt sicher ablegen, ohne ihn ist keine Sicherung lesbar:"
  echo "  ssh -p ${VPS_PORT:-22} -i $VPS_KEY ${VPS_USER:-root}@$VPS_HOST grep BACKUP_PASSPHRASE /opt/zeitly/.env"
fi
server SCALE="${SCALE:-2}" SKIP_BACKUP="${SKIP_BACKUP:-}" bash /opt/zeitly/ops/deploy.sh </dev/null
