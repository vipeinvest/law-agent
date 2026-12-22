# Vermögenscheck (FamilyOffice HNW)

Statische Web-App: Fragebogen in acht Blöcken, Vermögensblatt, vorsichtiger Plan (Rücklage, Aktienanteil, Szenarien, Risiken, 18 Themen).
Zieladresse: https://familyofficehnw.malelu.io

- Keine Abhängigkeiten, kein Backend. Eingaben bleiben im `localStorage` des Browsers.
- Regeln und Annahmen stehen offen in der App unter „Methode“, im Code in `src/engine.js` (Rechnung), `src/content.js` (Fragen, Themen, Quellen) und `src/plan.js` (Maßnahmen).
- Keine Verbindung zu Christoph von Ende oder der Huber von Ende GmbH.

## Bauen und testen

```
node build.mjs                    # public/ (Server) und dist/index.html (Einzeldatei)
node --test tests/*.test.cjs      # Rechenkern und Maßnahmen
node tests/smoke.cjs [URL]        # Browsertest, braucht Playwright
```

## Veröffentlichen

Automatisch über `.github/workflows/familyoffice-deploy.yml`, sobald diese Repository-Secrets gesetzt sind:

| Secret | Inhalt |
|---|---|
| `VPS_HOST` | IP oder Hostname des Servers |
| `VPS_SSH_KEY` | privater SSH-Schlüssel für das Deployment |
| `VPS_USER`, `VPS_PORT` | optional, sonst `root` und `22` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ZONE_ID` | optional, legt den DNS-Eintrag an, falls er fehlt |

Vom eigenen Rechner mit vorhandenem SSH-Schlüssel, ohne GitHub-Secrets:

```
VPS_HOST=<IP> VPS_KEY=~/.ssh/<schluessel> bash apps/familyoffice/ops/online.sh <voller Commit-Hash>
```

Von Hand auf dem Server: `bash apps/familyoffice/ops/deploy.sh`. Bei einem Fehler stellt das Skript die vorige Version wieder her, `ops/rollback.sh` geht einen Stand zurück.
Ohne Cloudflare-Token braucht es einen A-Eintrag `familyofficehnw` auf die IP des Servers.

## Vor dem öffentlichen Start

- Impressum in `src/app.js` um Anschrift, Firmenbuchnummer und UID ergänzen.
- Rechtlich klären, ob das Angebot in Österreich unter die Gewerbeberechtigung für Vermögensberatung fällt (§ 136a GewO).
- Danach `noindex` in `build.mjs` und `robots.txt` entfernen, wenn die Seite gefunden werden soll.
