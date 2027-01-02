#!/usr/bin/env bash
# Writes .env for a new server: makes the secrets itself and takes the rest from lines NAME=value on its input.
#   printf 'DATABASE_URL=%s\nRESEND_API_KEY=%s\n' "$DB" "$KEY" | ops/setup-env.sh
# An .env that exists is never changed.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
[ ! -e .env ] || { echo ".env ist schon da und bleibt, wie sie ist."; exit 0; }
declare -A given=()
while IFS= read -r line || [ -n "$line" ]; do
  line=${line%$'\r'}
  [[ $line =~ ^([A-Z][A-Z0-9_]*)=(.*)$ ]] || continue
  grep -q "^${BASH_REMATCH[1]}=" .env.example || { echo "Unbekannte Einstellung: ${BASH_REMATCH[1]}"; exit 2; }
  value=${BASH_REMATCH[2]}
  [[ $value != *\'* ]] || { echo "${BASH_REMATCH[1]}: ein einfaches Anführungszeichen geht hier nicht."; exit 2; }
  given[${BASH_REMATCH[1]}]=$value
done
[[ ${given[DATABASE_URL]:-} =~ ^postgres(ql)?://[^:@/]+:[^@]+@[^@/]+/.+$ ]] || { echo "DATABASE_URL fehlt oder sieht nicht aus wie postgresql://name:passwort@server:6543/postgres"; exit 2; }
[[ ${given[DATABASE_URL]} != *'<'* && ${given[DATABASE_URL]} != *'[YOUR-PASSWORD]'* ]] || { echo "In DATABASE_URL steht noch der Platzhalter statt des Passworts."; exit 2; }
[[ ${given[RESEND_API_KEY]:-} =~ ^re_[A-Za-z0-9_]+$ ]] || { echo "RESEND_API_KEY fehlt oder beginnt nicht mit re_"; exit 2; }
# Compose would read a $ as a variable and a # as the start of a comment
quoted() { if [[ $1 =~ ^[A-Za-z0-9_.:/@%+=,?\&-]*$ ]]; then printf %s "$1"; else printf "'%s'" "$1"; fi; }
random() { openssl rand -hex "$1"; }
for name in SESSION_SECRET:48 CRON_SECRET:24 OPERATOR_SECRET:24 BACKUP_PASSPHRASE:32; do
  [ -n "${given[${name%:*}]:-}" ] || given[${name%:*}]=$(random "${name#*:}")
done
trap 'rm -f .env.new' EXIT
while IFS= read -r line || [ -n "$line" ]; do
  name=${line%%=*}
  if [[ $line =~ ^[A-Z][A-Z0-9_]*= && -n ${given[$name]+x} ]]; then printf '%s=%s\n' "$name" "$(quoted "${given[$name]}")"; else printf '%s\n' "$line"; fi
done < .env.example > .env.new
mv .env.new .env
echo ".env ist angelegt: $(pwd)/.env"
