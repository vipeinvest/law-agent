# Fairhours – Betriebshandbuch (Runbook)

Stand: November 2026 · Betreiber: MALELU AI · Produkt-Slug `zeitly` · Domain `fairhours.malelu.io`

## 1. Architektur

| Schicht | Komponente | Redundanz / Schutz |
|---|---|---|
| Edge | Cloudflare (DNS, Proxy, TLS, DDoS) | Anycast, Caching statischer Assets |
| App | 2 × Docker-Container `zeitly-web` hinter Traefik (Let's Encrypt), Health-Check `/api/health`, automatischer Neustart | Rolling-Restart ohne Ausfall, Container-Limits 512 MB |
| Daten | Supabase Postgres (Projekt `zoantrfzmzhvrasuhvrd`, eu-west-1 Irland), Tabellen `zt_*`, RLS ohne Policies (nur Service-Zugang) | Supabase-Infrastruktur + eigenes tägliches verschlüsseltes Backup (30 Tage) im Volume `zeitly-backups`, optional Off-site via rclone |
| Mail | Resend (Absender `notify@malelu.io`) | Fehler werden in `zt_mail_log` protokolliert |
| Jobs | Sidecar `cron` (Backup 02:15, Housekeeping 03:45, Erinnerungen 06:50, fehlende Personen alle 5 Minuten; Start und Zeiten: `ops/cron.sh`) | läuft unabhängig von den Web-Containern |

Alle Grenzwerte und Rechtsgrundlagen des Regelwerks: `src/domain/rules.ts`. Datenmodell: `src/db/migrations/0001_init.sql`.

## 2. Erstinstallation auf dem Traefik-VPS

**Vorher:** DNS: Cloudflare → A-Record `fairhours.malelu.io` → `<VPS-IP>`, wie `hoststatement.malelu.io`. Dazu bereithalten: die Datenbank-Adresse (Supabase → Connect → Transaction pooler, Port 6543, mit Passwort) und den Schlüssel von Resend.

**Dann vom eigenen Rechner, ein Befehl:**

```bash
VPS_HOST=<VPS-IP> VPS_KEY=~/.ssh/<schluessel> bash ops/online.sh <Branch>   # ohne Angabe: main
```

Das Skript fragt nach Datenbank-Adresse und Resend-Schlüssel (nichts davon steht danach am eigenen Rechner), erzeugt alle anderen Geheimnisse auf dem Server und startet zwei Web-Container und `cron`. Fairhours liegt dort in einem eigenen Ordner (`/opt/fairhours`, erreichbar über `/opt/zeitly`), denn `/opt/law-agent` gehört einem anderen Dienst. Traefik muss im Docker-Netz `traefik` laufen, mit dem Eingang `websecure` und dem Zertifikatsdienst `letsencrypt`; fehlt das Netz, sagt es das Skript und ändert nichts. Liegt noch eine `.env` einer älteren Installation unter `/opt/zeitly`, wird sie übernommen.

**Danach:**

- Den Schlüssel der Sicherungen (`BACKUP_PASSPHRASE`) sicher ablegen; das Skript nennt den Befehl. Ohne ihn ist keine Sicherung lesbar.
- Bei Cloudflare mit Proxy (orange): `TRUSTED_PROXY_COUNT=2` in `.env`, und Traefik vertraut nur den Cloudflare-Netzen (gilt für alle Dienste, danach Traefik neu starten). Aktuelle Liste: https://www.cloudflare.com/ips/, IPv4 und IPv6, mit Komma getrennt: `--entrypoints.websecure.forwardedHeaders.trustedIPs=173.245.48.0/20,103.21.244.0/22,…`. Ohne Proxy bleibt es bei `1`. Siehe Abschnitt 6.
- Alles Weitere in `/opt/zeitly/.env` ist beschrieben (Registrierung, Preis, Impressum, KI). `ZEITLY_SEED=production` legt beim ersten Start MALELU AI und STEINERfood GmbH an, ohne E-Mails. Änderungen wirken nach `bash /opt/zeitly/ops/deploy.sh`, ohne Unterbrechung.
- `curl -fsS https://fairhours.malelu.io/api/health` zeigt `"ok":true` und `"warnings":[]`.

Das Schema wurde bereits per Migration im Supabase-Projekt angelegt (`zeitly_0001_init`, `zeitly_0002_onboarding_roster_api`); die App prüft beim Start `zt_migrations` und spielt neue Migrationen automatisch ein (starten zwei Replikas gleichzeitig, wartet eine auf die andere).

**Freigegebene Monate:** Mit der Freigabe wird der ganze Monat in `zt_periods.snapshot` gespeichert; Seiten, Exporte und API lesen ihn nur noch von dort. Monate, die vor `0003_period_snapshots` freigegeben wurden, ergänzt die App nach dem Start einmal im Hintergrund (Log: `[backfill] approved months frozen: …, with differences: …`). Gespeicherte Summen und Salden bleiben dabei, wie sie waren. Würde ein Monat heute anders berechnet, steht er für Admins unter Freigaben → „Ältere Freigaben mit Abweichungen“ und im Protokoll (`period.backfill`). Vor diesem Update ein Backup ziehen.

**Monate wieder öffnen:** Ein wieder geöffneter Monat rechnet mit Vertrag und Einstellungen seiner Freigabe weiter (`zt_periods.terms`), bis er neu freigegeben ist. Haben sich Vertrag oder Einstellungen geändert, zeigt der Dialog beide Ergebnisse, und der Admin kann stattdessen die heutigen wählen. Bei Monaten aus der Zeit vor `0003_period_snapshots` ist der alte Vertrag oft nicht gespeichert; dann zeigt der Dialog, was sich durch das Öffnen ändert.

**Mandanten beim Erststart (`ZEITLY_SEED=production`, `src/db/seed-production.ts`):**

| Mandant | Login-URL | Personen |
| --- | --- | --- |
| MALELU AI (`malelu`) | https://fairhours.malelu.io/login?org=malelu | Peter Vitzthum – Inhaber (office@malelu.io), Admin (vipeinvestag@gmail.com) |
| STEINERfood GmbH (`steinerfood`) | https://fairhours.malelu.io/login?org=steinerfood | Inge Monika Steiner & Matthias Steiner – Inhaber (Platzhalter-Adressen `inge.steiner@` / `matthias.steiner@steinerfood.com`, **inaktiv** bis bestätigt → Admin → Mitarbeiter → aktivieren/E-Mail korrigieren); Manuela Behr – Admin + erste Mitarbeiterin, **ohne** automatische Mail; Fragebogen-Link und Zugangs-Einladung schickt Peter erst nach Abstimmung mit STEINERfood von Hand (Admin → Mitarbeiter → Person → Onboarding → „Link senden“ bzw. Einladung) |

Der Seed ist idempotent: vorhandene Mandanten/Personen werden nie überschrieben; Mails gehen nur mit `ZEITLY_SEED_SEND=1` beim ersten Anlegen raus (Standard: aus). **Regel (Peter, 02.11.2026): Nichts an die STEINERfood-Geschäftsführung oder Manuela senden, bevor der Pilot ausgemacht ist.** Weitere Mitarbeiter:innen legt Manuela selbst an (Admin → Mitarbeiter → Neu, „Fragebogen senden“ ist vorausgewählt).

## 3. Deploy eines Updates

Drei Wege, alle führen zu `ops/deploy.sh` auf dem Server:

- **Vom eigenen Rechner:** derselbe Befehl wie bei der Erstinstallation (`ops/online.sh`).
- **GitHub Actions:** Actions → „Fairhours Deploy" → Run workflow (Branch, Replikas). Braucht die Secrets `VPS_HOST`, `VPS_USER`, `VPS_PORT`, `VPS_SSH_KEY`; beim ersten Lauf kann der Inhalt der `.env` als Secret `ZEITLY_ENV` hinterlegt sein, er wird nur geschrieben, wenn auf dem Server noch keine liegt.
- **Auf dem Server:** `bash /opt/zeitly/ops/deploy.sh` baut und startet den Stand, der dort liegt, auch nach jeder Änderung in `.env`.

**Was `deploy.sh` macht:** Sicherung der Datenbank, Image bauen, neue Container neben den alten starten. Erst wenn alle neuen gesund sind, gehen die alten: `/api/health` meldet dort zuerst „nicht verfügbar“, Traefik schickt ihnen nichts mehr, dann werden sie beendet. Nur wenn sich die Adresse (`ZEITLY_HOST`) oder eine andere Einstellung für Traefik ändert, ist die Seite dabei einige Sekunden weg; das Skript sagt es. Schlägt die Sicherung fehl, ändert sich nichts. Wird der neue Stand nicht gesund, zeigt es dessen letzte Meldungen, entfernt ihn, und der alte läuft weiter, ohne je gestoppt worden zu sein. Hatte der neue Stand die Datenbank schon umgestellt, bleibt das so. Die letzten fünf Images bleiben liegen. Geprüft wird das alles bei jeder Änderung mit `ops/test-deploy.sh`.

**Zurück auf einen früheren Stand:** `ops/online.sh` mit dem früheren Branch oder Tag (ab dem Stand, der `ops/online.sh` enthält). Schneller mit einem Image, das noch am Server liegt: `docker image ls zeitly` zeigt sie, dann `ZEITLY_RUNNING=<Kennung>` in `/opt/zeitly/.env` eintragen und dort `docker compose up -d --no-build web` ausführen (kurze Unterbrechung). Die Datenbank geht dabei nicht zurück; dafür gibt es die Sicherung von vor dem Update (Abschnitt 5).

**Checkliste nach dem Deploy:**

- [ ] Einmal sichern und das Ergebnis lesen: `docker compose exec cron sh /ops/backup.sh` endet mit `backup ok …`.
- [ ] `/api/health` von außen: `ok: true` und `warnings: []`. Steht dort etwas über die Cloudflare-Adresse, fehlen `trustedIPs` in Traefik oder `TRUSTED_PROXY_COUNT=2` in `.env` (Abschnitt 6). Bei bestehenden Installationen beides einmalig nachtragen, danach `bash ops/deploy.sh`.
- [ ] Einmal anmelden: Admin → Protokoll zeigt in der Spalte IP die eigene öffentliche Adresse.

## 4. Monitoring & Checks

- `GET /api/health` → `{ ok, db, dbMs, mail, problems[], warnings[] }`; `ok=false` bei fehlender Konfiguration oder DB-Fehler (HTTP 503). `warnings` (z. B. falsche Proxy-Einstellung) ändern den Status nicht, sollten aber geprüft werden. In Uptime-Monitor (z. B. Cloudflare Health Check / Betterstack) eintragen, Intervall 1 min.
- `docker compose ps`, `docker compose logs -f web`
- **Jemand meldet eine Fehlernummer:** Sie steht neben der Ursache im Log: `docker compose logs web | grep -B 15 <Nummer>`.
- **App oder Datenbank kurz weg:** Wer die App schon einmal am Gerät offen hatte, sieht die gespeicherte Startseite und kann stempeln; die Stempelungen gehen hinaus, sobald der Server wieder antwortet. Andere Seiten zeigen eine Meldung mit „Nochmal versuchen“. Das gemeinsame Tablet braucht den Server.
- Backup-Log: `docker compose exec cron cat /backups/backup.log`. Gelingt zwei Tage lang keine Sicherung, steht das in `warnings`, und `OPERATOR_EMAIL` bekommt eine Mail (höchstens eine je Woche).
- Mail-Fehler: `select * from zt_mail_log where status='failed' order by created_at desc`

## 5. Backup & Restore

- Täglich 02:15 Uhr: `ops/backup.sh` → `pg_dump` der `zt_*`-Tabellen samt den Funktionen ihrer Trigger, gzip, AES-256 (gpg symmetric), Aufbewahrung höchstens 30 Tage. Jede Datei wird nach dem Schreiben entschlüsselt und ganz gelesen; erst dann bekommt sie ihren Namen. Schlägt etwas fehl, endet der Lauf mit `backup FAILED`, und ältere Sicherungen bleiben stehen.
- **Sofort sichern** (auch vor jedem Update): `docker compose exec cron sh /ops/backup.sh`.
- **Dateien aus der Zeit vor `0051_jobs` prüfen:** Das frühere Skript rief `pg_dump` mit einer ungültigen Option auf und schrieb Dateien ohne Inhalt (rund 100 Byte). Sie sind keine Sicherung. Vor dem Update auf diesen Stand deshalb im Supabase-Dashboard oder mit `pg_dump` von Hand sichern, sobald Daten in der Datenbank stehen.
- Verbindung: `pg_dump` braucht eine durchgehende Sitzung. Beim gemeinsamen Pooler von Supabase nimmt das Skript von selbst Port 5432 statt 6543. Eine andere Adresse geht mit `BACKUP_DATABASE_URL`. `pg_dump` darf nicht älter sein als die Datenbank: das Image in `docker-compose.yml` (`postgres:17-alpine`) bei einem neuen Postgres mitziehen.
- Off-site: `BACKUP_RCLONE_REMOTE` setzen (z. B. `drive:Fairhours-Backups` für Google Drive, Hetzner Storage Box oder Cloudflare R2), das Ziel selbst in `.env` als `RCLONE_CONFIG_<NAME>_…` beschreiben (https://rclone.org/docs/#environment-variables), dann `docker compose up -d --force-recreate cron`. Jede Sicherung wird zusätzlich dorthin kopiert, verschlüsselt wie sie ist. Eine Kopie, die nicht gelingt, gilt als gescheiterter Lauf. Alte Dateien am Ziel löscht das Skript nicht: dort eine Aufbewahrung von 30 Tagen einstellen (Löschkonzept).
- **Wiederherstellen:** `docker compose exec cron sh /ops/restore.sh /backups/<datei> '<ziel-url>'`. Ziel ist eine leere Datenbank oder eine, in der die App schon gestartet ist, aber noch keine Firma steht. Es wird alles eingespielt oder nichts. Stehen dort Firmen, bricht das Skript ab; `docker compose exec -e RESTORE_REPLACE=1 cron …` ersetzt sie.
- **Wiederherstellungstest vierteljährlich** (Löschkonzept): in eine leere Test-Datenbank einspielen und in `docs/STATUS.md` protokollieren. Den Weg selbst prüft die CI bei jeder Änderung mit `ops/test-backup.sh` (Container wie am Server, Postgres 17, Vergleich aller Zeilen, Trigger und Rechte).
- Disaster Recovery: neues Supabase-Projekt oder Postgres 17, `restore.sh`, `DATABASE_URL` tauschen, `deploy.sh`. Fehlende Migrationen spielt die App beim Start ein.
- **Zurück auf die vorige Version:** Die Fassung mit den Migrationen 0001 und 0002 läuft auch auf der aktualisierten Datenbank (geprüft: stempeln, ändern, Abwesenheit, Monat abschließen, Housekeeping). Zurück geht es also mit dem Image der alten Fassung (Abschnitt 3), ohne etwas einzuspielen. Was es erst in der neuen Fassung gibt, ist so lange nicht zu sehen und bleibt gespeichert.

## 6. Sicherheit

- Personen ohne E-Mail-Adresse bekommen vom Betrieb einen persönlichen Link (`/einladung#…`, 14 Tage, einmal benutzbar, nur als Prüfwert gespeichert) und bestätigen dort ihre eigene Adresse mit dem Einmalcode. Protokoll: `user.join_link`, `user.join`.
- Login nur per E-Mail-Einmalcode (6 Stellen, 10 min, max. 5 Versuche je Anschluss und Code-Anforderung); Sitzungen 30 Tage, httpOnly/SameSite=Lax/Secure. Ohne `RESEND_API_KEY` antwortet die Anmeldung mit 503; angezeigt wird ein Code nur im Demo-Modus (`ZEITLY_DEMO=1`).
- Grenzen beim Login (`LIMITS` in `src/lib/auth.ts`, Zähler in `zt_rate_limits`). Unbekannte Adressen bekommen dieselben Antworten:

  | Was | je Internetanschluss | je E-Mail von einem Anschluss | je E-Mail insgesamt |
  |---|---|---|---|
  | Code anfordern | 200 / h, dann 429 mit Wartezeit | 5 / 15 min, dann 429 mit Wartezeit | 20 / h, danach höchstens alle 5 min eine Mail (der letzte Code gilt weiter) |
  | falscher sechsstelliger Code | 100 / h | 15 / 6 h | 60 / 24 h |

  - Ein Büro mit vielen Personen hinter einem Anschluss passt hinein.
  - Ist eine Grenze für falsche Codes erreicht, werden sechsstellige Codes dort mit 429 abgelehnt. Der nächste angeforderte Code hat dann **zehn Stellen**. Er ist nicht zu erraten und wird nie gesperrt. So kommt die Person immer hinein, egal was andere eingeben.
  - „Insgesamt“ gilt nicht an Anschlüssen, an denen sich die Person in den letzten 90 Tagen angemeldet hat. Ein Gerät, auf dem sie sich schon angemeldet hat (Cookie `zt_device`, 1 Jahr, signiert, ohne E-Mail-Adresse), hat einen eigenen Zähler „insgesamt“ und keine Grenze je Internetanschluss.
  - Falsche Codes stehen im Protokoll als „Anmeldung fehlgeschlagen“, nach Erreichen einer Grenze nicht mehr einzeln. Zähler von Hand löschen: `delete from zt_rate_limits;`
- **Gemeinsames Tablet (`/stempeluhr`):** Ein Admin erstellt unter Mitarbeiter → „Stempeluhr“ einen Code (30 min, einmal gültig). Damit wird das Gerät verbunden, eine Anmeldung in diesem Browser endet dabei. Das Tablet hat einen eigenen Schlüssel (Cookie `zt_tablet`, 400 Tage, erneuert sich im Betrieb) und kann nur Namen zeigen und mit PIN stempeln. „Entfernen“ sperrt es sofort.
  - PINs: 4 Ziffern, vom System gewählt, nur als HMAC mit `SESSION_SECRET` in `zt_pins`. **Wird `SESSION_SECRET` geändert, gelten alle PINs und Tablet-Verbindungen nicht mehr** und müssen neu vergeben werden.
  - Grenzen je Person: 5 falsche PINs in 5 Minuten, 30 am Tag; eine neue PIN hebt beides auf. Verbinden: 30 Versuche je Internetanschluss und Stunde.
  - Stempelungen vom Tablet stehen im Protokoll mit dem Namen des Tablets.
  - Jede Person mit Zugang zum Gerät sieht die Namensliste. Am Gerät selbst die Seite festlegen (iPad: Geführter Zugriff, Android: App anheften).
- **Client-Adresse (`TRUSTED_PROXY_COUNT`):** Die App nimmt aus `X-Forwarded-For` nur den Eintrag, den der eigene Proxy geschrieben hat, von rechts gezählt.
  - `1` (Standard): Traefik allein, wie in `docker-compose.yml`. Das ist immer fälschungssicher. Steht Cloudflare davor (Proxy orange), sieht die App damit nur die Cloudflare-Adresse, die sich viele Kund:innen teilen. Solche Adressen zählen beim Login nicht als Anschluss (keine gemeinsame Sperre, dafür entfallen die Grenzen je Anschluss), und `/api/health` meldet es unter `warnings`.
  - `2`: Cloudflare → Traefik. Vorher in der statischen Traefik-Konfiguration nur die Cloudflare-Netze (https://www.cloudflare.com/ips/) als vertrauenswürdig eintragen: `--entrypoints.websecure.forwardedHeaders.trustedIPs=<Netze>`. Nie `forwardedHeaders.insecure=true` verwenden, sonst kann der Eintrag gefälscht werden.
  - `0`: kein Proxy; es wird keine Adresse verwendet.
  - Prüfen: `curl https://fairhours.malelu.io/api/health` von außen, `warnings` muss leer sein. Dann anmelden und Admin → Protokoll öffnen: In der Spalte IP muss die eigene öffentliche Adresse stehen.
- **Datenbank-TLS (`DATABASE_SSL`, `DATABASE_SSL_CA`):** Ohne Angabe ist die Verbindung zu Supabase verschlüsselt, das Zertifikat wird aber nicht geprüft. Empfohlen ist die Prüfung:
  1. Supabase → Project Settings → Database → SSL Configuration → Zertifikat herunterladen.
  2. In `.env`: `DATABASE_SSL=verify` und `DATABASE_SSL_CA="-----BEGIN CERTIFICATE-----\nMIID…\n-----END CERTIFICATE-----"` (eine Zeile, Umbrüche als `\n`; erzeugen mit `awk 'NF {printf "%s\\n", $0}' prod-ca.crt`). Alternativ ein Dateipfad im Container (Datei als Volume einbinden).
  3. `bash ops/deploy.sh`, dann `/api/health` prüfen: `db` muss `ok` sein. Bei `self-signed certificate in certificate chain` passt die CA nicht. Zurück: beide Werte leeren.

  Werte: `verify` (Zertifikat und Hostname geprüft), `require` (nur verschlüsselt), `disable` (nur für lokale Datenbanken). Ein falscher Wert verhindert die Verbindung, statt ungeprüft zu verbinden. Gilt für die App; Backup und Restore laufen über `pg_dump`/`psql` und brauchen dafür `PGSSLMODE=verify-full` und `PGSSLROOTCERT=<Datei im cron-Container>`.
- CSP, HSTS, X-Frame-Options DENY, keine Third-Party-Skripte, keine Tracker.
- Rollen: owner/admin/manager/payroll/employee; serverseitige Prüfung in jeder Route; Mitarbeiter sehen nur eigene Daten.
- Alle schreibenden Aktionen im Audit-Log (`zt_audit_log`, append-only aus Sicht der App).
- Secrets ausschließlich in `.env` auf dem VPS (Rechte 600) – nie im Repo.
- Incident: Container stoppen (`docker compose stop web`), Session-Tabelle leeren (`delete from zt_sessions`), Ursache analysieren, Kunden binnen 24 h informieren (AVV), Datenschutzbehörde ggf. binnen 72 h.

## 7. Datenschutz-Automatik

- Erinnerungen täglich 06:50 (Cron-Sidecar → `POST /api/internal/reminders`, `ops/reminders.sh`): nur für Betriebe, die sie unter Einstellungen → „Automatische Erinnerung“ eingeschaltet haben. Wer mit offenen Tagen oder einem nicht eingereichten Vormonat in eine neue Woche oder einen neuen Monat geht, bekommt am ersten eigenen Arbeitstag eine E-Mail (Protokoll `period.auto_remind`). Nach einem Update mit neuer `docker-compose.yml` den Dienst `cron` neu erstellen, sonst fehlt der Aufruf.
- Alle 5 Minuten (`POST /api/internal/late`, `ops/late.sh`): nur für Betriebe, die unter Einstellungen → „Automatische Erinnerung“ das Melden zu Schichtbeginn eingeschaltet haben. Wer 15 Minuten nach Beginn einer veröffentlichten Schicht nicht eingestempelt ist, bekommt eine E-Mail, die Führungskraft auch (je Schicht einmal, spätestens 75 Minuten nach Beginn; Protokoll `timer.late_told`). Schichten, die nach 23:44 beginnen, werden nicht gemeldet.
- Der Aufruf um 06:50 verschickt Montag bis Freitag, außer an Feiertagen, die Hinweise auf Qualifikationen, die in den nächsten 60 Tagen ablaufen: je Eintrag und Datum einmal, an die Person und ihre Führungskraft, für alle Betriebe, die ein Ablaufdatum eingetragen haben.
- Housekeeping täglich (Cron-Sidecar 03:45 → `POST /api/internal/housekeeping`): Login-Codes > 24 h, Registrierungen > 7 Tage, Sitzungen > 90 Tage, Mail-Log > 1 Jahr, Import-Jobs > 1 Jahr, abgelaufene Login-Zähler, Verfügbarkeiten 30 Tage nach ihrem letzten Tag (wöchentliche ohne Ende bleiben, bis jemand sie entfernt), Anfragen zum Einspringen 90 Tage nach dem Versand; außerdem **Auto-Übernahme Dienstplan** für Personen mit „automatisch übernehmen“ (veröffentlichte Schichten der letzten 7 Tage ohne Buchung → Ist-Buchung Quelle `plan`, protokolliert als `plan.auto_adopt`). Außerdem endet dort der Zugang von Ausgetretenen, wenn der Betrieb das unter Einstellungen → „Zugang nach dem Austritt“ eingestellt hat (`accessEnded`, im Protokoll „Zugang nach dem Austritt beendet“). Es geschieht je Austrittsdatum nur einmal: Wer danach wieder freigeschaltet wird, bleibt es.
- Vor dem Einsatz des Dienstplans die Datenschutzinformation und das Verarbeitungsverzeichnis des Betriebs um Dienstplan, Verfügbarkeiten (ohne Grund) und Anfragen zum Einspringen ergänzen.
- Onboarding-Dokumente (Ausweisfotos usw.) liegen als bytea in `zt_files` (max. 8 MB, SHA-256) – Zugriff nur für Admin/Inhaber und die angemeldete Person selbst. Entfernt die Person eine Datei im Fragebogen, wird sie sofort gelöscht; ältere, nur als gelöscht markierte Dateien räumt das Housekeeping ab.
- Fragebogen-Link: 14 Tage gültig, nur bis zum Absenden bearbeitbar. Danach zeigt er nur noch „Danke“ (keine Angaben, keine Uploads). Ein neuer Link oder das Deaktivieren der Person beendet alte Links. Admin → Mitarbeiter → Person → Onboarding: „Link sperren“ zieht einen offenen Link zurück, „Wieder öffnen“ schickt nach dem Absenden einen neuen Link mit den bisherigen Angaben. Mit der ersten Änderung verfallen „abgesendet“, „geprüft“ und „an LV gesendet“. Wird der Link dann gesperrt oder läuft er ab, steht der Status auf „geändert“: An die Lohnverrechnung geht erst wieder etwas, wenn die Person neu absendet oder ein Admin die Angaben als geprüft markiert. Je Person ist höchstens ein Link offen.
- Jährlicher Löschlauf (7 Jahre nach Jahresende, § 132 BAO): Einstellungen → „Aufbewahrung & Löschlauf" (nur Inhaber:in), mit Vorschau und Protokolleintrag. Der Lauf merkt sich je Person, mit welchem Saldo der erste verbleibende Monat beginnt (`zt_users.history_cut`); das Zeitkonto läuft von dort weiter. Dasselbe gilt für den offenen Urlaub (`zt_vacation_bookings`, neuer Stand zum 1. Jänner nach dem Stichtag). Personen mit Löschsperre (`zt_users.retention_hold`, Mitarbeiter → Person → Stammdaten) lässt er ganz aus. Läuft als eine Transaktion:
  - gelöscht: Buchungen, Abwesenheiten, Schichten im Dienstplan, Monate und Protokoll bis zum Stichtag;
  - Personen mit Austritt bis zum Stichtag: Dokumente, Personalfragebogen, Fragebogen-Links, Sitzungen, laufende Stempelung und Mail-Protokoll werden gelöscht, die Person wird anonymisiert. Noch aufzubewahrende Zeiten und Monatswerte (auch `zt_periods.snapshot`) bleiben ohne Name, Personalnummer, Notizen und IP. Im Protokoll bleiben Aktion und Zeitpunkt; Name, aktuelle und frühere E-Mail-Adressen, IP und Freitext (Notizen, Begründungen) werden entfernt, auch in Einträgen anderer, die die Person nennen;
  - das Housekeeping holt das für früher anonymisierte Personen nach, solange noch irgendwo personenbezogene Reste stehen (`anonymisedCleaned`, danach 0). In Backups sind gelöschte Daten nach 30 Tagen weg.
  - Offen: eine kürzere Frist für Ausweiskopien (z. B. nach Prüfung und Anmeldung) muss der Betrieb festlegen; bis dahin gelten auch dafür 7 Jahre.
- Datenauskunft je Mitarbeiter:in (§ 26 Abs 8 AZG, Art. 15/20 DSGVO): die Person selbst unter Profil → „Meine Aufzeichnungen", Admin und Inhaber:in unter Mitarbeiter → Person → Stammdaten → „Datenauskunft", auch nach dem Austritt. ZIP mit Tabellen (CSV), Dokumenten und allen Datensätzen (JSON); wird protokolliert.
- Gesamtexport der Firma: Einstellungen → „Alle Daten herunterladen" (nur Inhaber:in), für Anbieterwechsel, Vertragsende und vor dem Löschlauf. Er wird beim Senden erzeugt, nichts bleibt am Server liegen. Zugangsgeheimnisse (Codes, PINs, Schlüssel) sind nicht enthalten. Je Firma läuft einer, je Container zwei gleichzeitig; sonst kommt 429 mit der Bitte, es später zu versuchen. Mit 300.000 Buchungen und 1,4 GB Dokumenten gemessen: rund 80 Sekunden, höchstens 250 MB Speicher.
- Beim Ändern von Datenarten oder Fristen die Unterlagen in `deliverables/zeitly` mitziehen (`python3 erzeugen.py` macht daraus Word und PDF).

## 8. Schnittstelle Lohnverrechnung (API v1)

Dokumentation in `ops/API.md`. Schlüssel je Mandant unter Einstellungen → Schnittstelle (nur Inhaber:in); nur Hash gespeichert, Scopes pro Schlüssel, Widerruf sofort wirksam, `last_used_at` sichtbar. Für BMD/DATEV/Steuerberatung reicht in der Regel `read:payroll`.

## 9. Registrierung und Testphase

- **Öffnen:** erst wenn Nutzungsbedingungen und Vertrag zur Auftragsverarbeitung geprüft und öffentlich abrufbar sind. Dann in `.env`: `ZEITLY_SIGNUP=1`, `SIGNUP_TERMS_URL`, `SIGNUP_DPA_URL`, `SIGNUP_TERMS_VERSION` (z. B. `2027-01`). Fehlt eine Angabe, bleiben `/registrieren` und `/api/signup` geschlossen (404) und `/api/health` nennt den Grund unter `warnings`; die App selbst läuft normal weiter. Schließen: `ZEITLY_SIGNUP=0`; bestehende Testfirmen laufen weiter.
- **Suchmaschinen:** Mit offener Registrierung stehen Startseite und Registrierung in `/sitemap.xml` und dürfen in die Suche; alles andere sagt `noindex`. `APP_URL` muss die öffentliche Adresse sein, sie steht in Sitemap und Linkvorschau. Die Adresse kann man in der Google Search Console anmelden.
- **Preis:** `PRICE_TEXT` in `.env`, ein Satz, so wie ihn Interessenten lesen sollen. Er steht auf der Startseite unter den Fragen und bei Admins im Hinweis auf das Ende der Testphase. Leer = die App sagt nichts zum Preis, und bestellt wird per E-Mail statt in der App.
- **Ablauf:** Formular → Code per E-Mail (30 min, 5 Versuche) → Firma, Inhaber:in und Sitzung. Zustimmung mit Version, Zeitpunkt und E-Mail steht in `zt_orgs.terms_*`. Eine Nachricht geht an `OPERATOR_EMAIL`.
- **Grenzen:** 10 Registrierungen je Anschluss und Stunde, 5 je E-Mail-Adresse und Stunde, 300 am Tag insgesamt (`LIMITS` in `src/lib/signup.ts`). In der Testphase 50 Personen und 100 E-Mails am Tag, davon 10 an Adressen außerhalb der Firma (`TRIAL` in `src/lib/trial.ts`); Webadressen werden aus diesen Mails entfernt. Anmeldecodes zählen nicht. Den Personalfragebogen mit Ausweisdokumenten gibt es erst nach der Umstellung. KI-Funktionen sind für registrierte Firmen aus (`settings.ai = false`).
- **Dauer:** 30 Tage, mindestens bis zum 10. des Folgemonats (Wiener Zeit), damit der erste Monatsabschluss in den Test fällt. Ein Test, der zwischen dem 1. und dem 10. enden würde, läuft bis zum 10.
- **Nach dem Ende:** Ansehen, Exportieren und das Beenden einer laufenden Uhr gehen weiter, neue Einträge werden mit 402 abgelehnt. Admins sehen den Hinweis ab 10 Tagen vorher, danach sehen ihn alle. Es wird nichts verrechnet, und gelöscht wird nur nach Ankündigung (nächster Punkt).
- **Bestellen in der App:** offen, sobald `PRICE_TEXT` und die drei Angaben `SIGNUP_TERMS_*`/`SIGNUP_DPA_URL` gesetzt sind. Inhaber:innen bestellen unter „Einstellungen → Testphase“ oder über den Hinweis: Firma, Anschrift, UID, Rechnungsadresse. Die Bestellung steht in `zt_orders` mit Preis und Version der Bedingungen, wie sie angezeigt wurden; beides bleibt, wenn die Firma ihre Angaben später richtigstellt; eine Nachricht mit allen Angaben geht an `OPERATOR_EMAIL` (kommt sie nicht hinaus, versucht es der Lauf um 06:50 wieder). Mit der ersten Bestellung läuft der Test noch mindestens 14 Tage, damit niemand warten muss. Bestätigt wird mit `activate` (unten); dann bekommt die Firma eine E-Mail und hat keine Grenzen mehr. Steht in der Antwort `"ownerTold":false`, ging die E-Mail nicht hinaus: denselben Aufruf wiederholen, er schickt nur sie noch einmal. Rechnungen schreibt die App nicht.
- **E-Mails zum Testende:** Der Lauf um 06:50 schreibt Inhaber:innen einmal in der letzten Woche und einmal nach dem Ende. Liegt eine Bestellung vor, geht die Erinnerung stattdessen an `OPERATOR_EMAIL`; ist der Test zu Ende und die Bestellung noch offen, erfahren es beide.
- **Firma löschen (AVV § 10):** In der Testphase und danach können Inhaber:innen das selbst („Einstellungen → Firma löschen“), bei Firmen mit Vertrag merkt es der Betreiber vor (`close`, siehe unten). Ab dann sehen alle mit Zugang den Tag in der App (am Tablet der Stempeluhr nicht), Inhaber:innen, die schon angemeldet waren, bekommen sofort und in der letzten Woche eine E-Mail (sonst geht sie an `contact_email`). Die Antwort auf `close` nennt mit `ownerTold`, ob sie hinausging. Verlängern, Umstellen und Bestellen geht erst wieder nach `keep`. Bleibt eine Löschung liegen, steht das in `/api/health` unter `warnings`, und `OPERATOR_EMAIL` bekommt eine Mail. Bis dahin lässt sich alles herunterladen und die Löschung zurücknehmen (`keep`; was der Betreiber vorgemerkt hat, nur durch ihn). Am Tag selbst löscht der Lauf um 03:45 alles und bestätigt es per E-Mail (geht sie zwei Wochen lang nicht hinaus, bekommt `OPERATOR_EMAIL` Bescheid und die Adressen werden vergessen); `zt_closed_orgs` behält 3 Jahre Name, Kürzel, Zahl der Personen und Buchungen und den Tag. In den Sicherungen am Server verschwinden die Daten binnen 30 Tagen; am Ziel von `BACKUP_RCLONE_REMOTE` dieselbe Frist einstellen. Nach dem Löschen einer mitgelieferten Firma `ZEITLY_SEED` bzw. `BOOTSTRAP_*` aus `.env` nehmen. Wird eine Sicherung eingespielt, in der die Vormerkung schon steht, löscht der nächste Lauf wieder; bei einer älteren `close` nochmals ausführen.
- **Lange abgelaufene Tests:** bleiben gespeichert, solange `TRIAL_CLOSE_DAYS` in `.env` leer ist. Mit z. B. `90` merkt der Lauf um 06:50 Tests ohne Bestellung 90 Tage nach dem Ende zur Löschung in 30 Tagen vor, mit E-Mail an die Inhaber:innen; geht keine hinaus, beginnt die Frist nicht.
- **Von Hand angelegte Firmen** haben kein Enddatum (`trial_ends_at` leer) und keine dieser Grenzen.
- **Verlängern oder umstellen** (braucht `OPERATOR_SECRET` in `.env`, z. B. `openssl rand -hex 24`; ohne ist die Schnittstelle zu):

  ```bash
  A="Authorization: Bearer $OPERATOR_SECRET"; U=https://fairhours.malelu.io/api/internal/orgs
  curl -s -H "$A" $U                                                             # Firmen mit Testende, Personen, letzter Buchung, Bestellung
  curl -s -H "$A" -d '{"action":"extend","slug":"holzer-gmbh","days":14}' $U
  curl -s -H "$A" -d '{"action":"activate","slug":"holzer-gmbh"}' $U             # Vertrag geschlossen: keine Grenzen mehr
  curl -s -H "$A" -d '{"action":"close","slug":"holzer-gmbh"}' $U                # Vertrag endet: in 30 Tagen löschen ("days" für eine andere Frist)
  curl -s -H "$A" -d '{"action":"keep","slug":"holzer-gmbh"}' $U                 # doch nicht löschen
  ```

## 10. Bekannte Grenzen (R2M-Status)

- Zuschlagshöhen (50 %/100 %, KV-Sonderregeln, Durchrechnungszeiträume) werden als Buckets geliefert, die Bewertung macht die Lohnverrechnung.
- KJBG (Jugendliche) wird im Onboarding erkannt (Alter < 18 → Hinweis), die KJBG-Grenzwerte selbst und Mutterschutz-Sonderregeln sind im Regelwerk nicht abgebildet.
- ÖGK-Anmeldung (ELDA) wird vorbereitet (Mindestangaben-PDF), nicht elektronisch übermittelt – das macht die Lohnverrechnung mit ihrer ELDA-Software.
- KI-Funktionen (Extraktion, Prüfbericht-Einordnung) sind Vorschläge; verbindlich wird nur, was Mitarbeiter:in bzw. Admin bestätigt.
- Kein Single-Sign-on, keine native App (PWA installierbar, Offline-Stempeln mit Nachsynchronisation).
- Offline-Stempelungen bleiben am Gerät, bis der Server sie gebucht hat – auch bei abgelaufener Anmeldung; gesendet wird nur im Konto der Person, die gestempelt hat. Abgelehnte Stempelungen (z. B. Uhr läuft schon, älter als 36 Stunden) stehen in der App unter „Nicht übertragen“: nochmals senden, von Hand nachtragen oder verwerfen. Eine Stempelung gilt nur für die Uhr, für die sie getippt wurde; bleibt nach einem abgelehnten Stopp die Uhr offen, bietet die Liste „Uhr verwerfen“ an. Antwortet der Server mit 503 (Datenbank nicht erreichbar, auch bei Neustart), warten die Stempelungen am Gerät und werden danach mit der richtigen Uhrzeit gebucht. Kennungen übertragener Stempelungen (`zt_client_actions`) werden nach 90 Tagen gelöscht.
- Gemeinsames Tablet: braucht eine Verbindung. Eine Stempelung wird bei Ausfall zwei Minuten lang mit der ursprünglichen Uhrzeit wiederholt, danach meldet das Tablet, dass sie nicht bestätigt ist. PINs werden bewusst nicht am Gerät gespeichert. Wird das Tablet während eines Ausfalls neu gestartet, zeigt der Browser eine Fehlerseite und muss danach einmal neu geladen werden. Personen ohne E-Mail-Adresse haben kein eigenes Konto: Abwesenheiten, Einreichen und Ausdrucke übernimmt die Führungskraft oder ein Admin.
- Supabase Free-Plan hat keine Point-in-Time-Recovery → eigenes Backup ist Pflicht; für zahlende Kunden Supabase Pro (PITR) oder eigenes Projekt je Kunde empfehlen.
