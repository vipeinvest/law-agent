# Fairhours API v1 (read-only) – Schnittstelle Lohnverrechnung / Buchhaltung

Basis-URL: `https://fairhours.malelu.io/api/v1` · Format: JSON (UTF-8) · Zeiten: ISO 8601, Instants in UTC · Stunden: Dezimal (z. B. `7.75`).

## Authentifizierung

Jeder Mandant (Betrieb) erzeugt eigene Schlüssel unter **Admin → Einstellungen → Schnittstelle** (nur Inhaber:innen). Der Schlüssel wird genau einmal angezeigt und nur als Hash gespeichert.

```
Authorization: Bearer zt_live_<prefix>.<secret>
```

Ein Schlüssel trägt **Scopes**; fehlt der Scope für einen Endpunkt, antwortet die API mit `403`. Ohne/mit ungültigem Schlüssel: `401`. Jeder Zugriff aktualisiert `last_used_at`; Widerruf wirkt sofort.

Je Schlüssel sind 120 Anfragen pro Minute möglich. Darüber antwortet die API mit `429`; der Header `Retry-After` nennt die Sekunden bis zum nächsten Versuch.

| Scope            | Endpunkte                                      |
| ---------------- | ---------------------------------------------- |
| `read:employees` | `/employees`                                   |
| `read:profiles`  | `/employees/{id}/profile`                      |
| `read:time`      | `/time-entries`, `/absences`                   |
| `read:shifts`    | `/shifts`                                      |
| `read:payroll`   | `/payroll/{year}/{month}`                      |

## Endpunkte

### `GET /employees[?includeInactive=1]`
Stammliste (ohne Lohnverrechnungs-Rollen).
```json
{ "data": [ { "id": "uuid", "personnelNo": "SF-003", "name": "Manuela Behr", "email": "…", "role": "admin", "active": true,
  "weeklyHours": 40, "workDays": [1,2,3,4,5], "recordsTime": true, "trackingStart": null, "recordMode": "full", "gleitzeit": true, "allIn": false,
  "startDate": "2026-01-07", "endDate": null, "vacationDaysPerYear": 25 } ] }
```
`email` ist `null` bei Personen ohne Adresse (sie stempeln am gemeinsamen Tablet). `recordsTime: false`: Die Person erfasst keine Arbeitszeit und fehlt daher in `/payroll`. `trackingStart`: erster Tag des Zeitkontos, `null` = ab Eintritt.

### `GET /employees/{id}/profile`
Personalstammdaten aus dem Onboarding-Fragebogen (Person, Kontakt, Bank, Steuer/Familie, Beschäftigung) inkl. Vollständigkeit, Validierungshinweisen und Dokumentliste (nur Metadaten + SHA-256, keine Binärdaten). `submittedAt` und `reviewedAt` gelten für genau diese Angaben: Ändert die Person nach dem Wieder-Öffnen etwas, sind beide `null`, bis neu abgesendet bzw. geprüft wurde. Nur Angaben mit einem der beiden Zeitpunkte übernehmen.

### `GET /time-entries?from=YYYY-MM-DD&to=YYYY-MM-DD[&userId=uuid]`
Einzelbuchungen: `startAt/endAt` (UTC), `breakMinutes`, `breaks` (`[{start, end}]` in UTC, zusammen `breakMinutes`; `null`, wenn nur die Dauer der Pause bekannt ist), `durationMinutes` (nur bei Dauer-Erfassung), `type` (`work|travel|ride|oncall`; `ride` ist Reisezeit, bei der die Person nicht selbst gefahren ist), `location` (`office|remote|field`), `site` (Name, wenn es ein vom Betrieb benannter Ort ist, z. B. `Werkstatt`; `location` ist dann `office`; sonst `null`), `projectId`, `source` (`timer|manual|import|correction|plan`), `status`.

### `GET /absences?from&to[&userId]`
Abwesenheiten mit `type` (`vacation|sick|time_comp|special_leave|care_leave|training|unpaid|other`), `halfDay`, `minutes`, `status` (`requested|approved|rejected`). `minutes` steht nur bei Abwesenheiten für einige Stunden eines Tages, `halfDay` ist dann auch `true`.

### `GET /shifts?from&to[&userId]`
Dienstplan (SOLL): `date`, `start`, `end` (lokale Zeit `HH:MM`), `breakMinutes`, `location`, `site`, `status` (`draft|published`; eine veröffentlichte Schicht bleibt in dieser Fassung, bis eine Änderung veröffentlicht ist), `adoptedEntryId` (gesetzt, wenn der Plan als IST übernommen wurde).

### `GET /payroll/{year}/{month}`
Monatswerte je Mitarbeiter:in – dieselben Personen und Zahlen wie im XLSX-Lohnexport, auch Ausgetretene und Personen, die erst später in die Lohnverrechnung gewechselt sind (sie fehlen in `/employees`). `travel`, `night`, `sunday` und `holidayWork` sind in `worked` enthalten (`travel` nur, wenn Reisezeit als Arbeitszeit zählt); `overtime100` sind Überstunden, die in der Nacht, am Sonntag oder am Feiertag liegen. `mehrarbeitUpTo40` ist der Teil von `mehrarbeit`, der zwischen der Wochenarbeitszeit laut Kollektivvertrag und 40 Stunden liegt; für ihn gilt der Zuschlag des Kollektivvertrags statt der 25 % für Teilzeit. Der Wert ist 0, bis der Betrieb diesen Zuschlag angibt (Einstellungen → Arbeitszeitregeln). Liegt er unter 25 %, zählen bei Teilzeit gleich viele Stunden je Woche dazu, und zwar die ersten über dem Vertrag (§ 19d Abs 3c AZG).
```json
{ "data": [ { "userId": "uuid", "personnelNo": "SF-003", "name": "Manuela Behr",
  "status": "approved", "submittedAt": "…", "submittedBy": "employee", "submittedByName": "Manuela Behr", "approvedAt": "…", "countersignedAt": null,
  "hours": { "target": 168, "worked": 171.5, "travel": 3, "oncall": 0, "credit": 8, "normal": 160, "mehrarbeit": 0, "mehrarbeitUpTo40": 0,
             "overtime": 3.5, "overtime50": 3.5, "overtime100": 0, "night": 0, "sunday": 0, "holidayWork": 0,
             "timeComp": 0, "balanceStart": 2.25, "balanceCorrection": 0, "balanceEnd": 5.75 },
  "settlement": { "paid50": 2, "paid100": 0, "paidMehrarbeit": 0, "paidMehrarbeitUpTo40": 0, "kept": 1.5, "surchargeAsTime": 0.75, "surchargePaid50": 0, "surchargePaid100": 0, "covered": 0, "creditPaid": 0, "creditPaid50": 0 },
  "days": { "worked": 21, "holiday": 1, "remoteOnly": 15, "oncall": 0, "vacation": 0, "sick": 1 },
  "byProject": { "VERTRIEB": 120.5, "SHOP": 51 },
  "findings": [ { "code": "DAILY_MAX", "severity": "error", "date": "2026-10-07", "message": "…", "legalRef": "AZG § 9" } ] } ],
  "leaving": [],
  "meta": { "year": 2026, "month": 10, "unit": "decimal hours / days", "generatedAt": "…" } }
```
`settlement` sagt, was mit den Überstunden geschieht, wenn der Betrieb sie monatlich abrechnet (Einstellungen → Überstunden abrechnen): `paid50`, `paid100` und `paidMehrarbeit` sind auszuzahlen und in `balanceEnd` abgezogen (`paidMehrarbeitUpTo40` ist in `paidMehrarbeit` enthalten), `kept` bleibt mit `surchargeAsTime` am Zeitkonto, bei `surchargePaid50`/`surchargePaid100` ist nur der Zuschlag auszuzahlen, `covered` ist mit All-in abgegolten. `creditPaid` (ohne Zuschlag) und `creditPaid50` (mit 50 % Zuschlag) sind Guthaben früherer Monate, die ausbezahlt werden. `null`: Der Betrieb rechnet nicht monatlich ab, dann stehen die Überstunden aus `hours` zugleich in `balanceEnd`.

`status` zeigt den Freigabestand des Monats (`open|submitted|approved|exported|reopened`); für die Abrechnung sollten nur `approved`/`exported` übernommen werden. `findings` listet Auffälligkeiten nach AZG/ARG und zur Gleitzeitvereinbarung (Fehler/Warnungen), Zuschlagshöhen folgen dem Kollektivvertrag und werden in der Lohnsoftware bewertet. `countersignedAt`: wann die Person genau diese freigegebene Fassung bestätigt hat; `null`, wenn sie nicht gefragt wurde (sie hat den Monat unverändert selbst eingereicht) oder noch nicht geantwortet hat.

`leaving` listet alle, deren letzter Arbeitstag in diesem Monat liegt, auch Personen ohne Zeiterfassung: `userId`, `personnelNo`, `name`, `endDate`, `vacationDays` (offener Urlaub in Arbeitstagen nach § 10 UrlG, laufendes Jahr nach Kalendertagen), `vacationDaysOver` (über den Anteil hinaus verbraucht), `balance` (Zeitkonto in Stunden; `null` ohne Zeiterfassung und solange der letzte Tag nicht erreicht ist), `approved` (letzter Monat freigegeben) und `notes` (Hinweise als Text, bitte vor der Abrechnung lesen). Diese Werte kommen immer aus dem heutigen Stand.

Freigegebene und exportierte Monate kommen unverändert aus dem Stand der Freigabe (auch Name, Personalnummer und Vertrag). `submittedBy` sagt, wer den Monat eingereicht hat: `employee` (Mitarbeiter:in hat bestätigt), `employer` (Führungskraft hat eingereicht), `unknown` (nicht aufgezeichnet) oder `null` (ohne Einreichung freigegeben). `balanceCorrection` ist der in `balanceStart` enthaltene Teil aus einer späteren Korrektur schon freigegebener Vormonate.

## Fehler
`400` Parameter fehlen/ungültig · `401` kein/ungültiger Schlüssel · `403` Scope fehlt · `404` unbekannter Endpunkt/Datensatz · Body: `{ "error": "…" }`.

## Beispiel (BMD/DATEV-Import vorbereiten)
```bash
curl -s -H "Authorization: Bearer $ZEITLY_KEY" "https://fairhours.malelu.io/api/v1/payroll/2026/10" | jq '.data[] | {personnelNo, worked: .hours.worked, overtime: .hours.overtime, night: .hours.night}'
```
Alternativ ohne API: **Admin → Export** liefert XLSX (Lohnarten konfigurierbar), CSV und das PDF-Monatsjournal; Versand an die Lohnverrechnung per Knopfdruck.
