# Fairhours – Arbeitszeiterfassung für Österreich

> **Name:** Fairhours ist der internationale Produktname (Arbeitstitel bis 10.11.2026: „Zeitly“). Interne Bezeichner bleiben bewusst unverändert: Ordner `apps/zeitly`, Tabellen-Präfix `zt_`, Umgebungsvariablen `ZEITLY_*`, Workflows `zeitly-*.yml`. Marken- und Domainprüfung für „Fairhours“ steht noch aus.

Fairhours ist eine schlanke, mobile-first Web-App (PWA) für die gesetzeskonforme Arbeitszeiterfassung österreichischer KMU – gebaut für Teams, die remote, im Büro und im Außendienst arbeiten, und für Steuerberater:innen, die am Monatsende saubere Daten statt loser Excel-Tabellen wollen.

**Live (Pilot):** https://fairhours.malelu.io · **Demo:** `pnpm dev:demo` → http://localhost:3100 (Demo-Konten auf der Login-Seite)

## Was Fairhours kann

- **Stempeluhr** mit Start/Pause/Stopp, Arbeitsort (Büro · Telearbeit · Außendienst und eigene Orte wie Werkstatt oder Filiale, auch je Tablet), Reisezeit, Projekt/Kostenstelle, Notiz – offline-fähig, Nachbuchung per Tag/Woche.
- **Gemeinsame Stempeluhr am Tablet:** Für Küche, Werkstatt, Lager und alle ohne Firmen-E-Mail oder eigenes Handy. Ein Admin verbindet ein beliebiges Tablet einmal per Code (`/stempeluhr`), danach tippt man auf den eigenen Namen, gibt eine 4-stellige PIN ein und stempelt Start, Pause und Stopp. Nach der PIN sieht man die eigenen Buchungen der letzten sieben Tage und die nächsten Schichten, aber keinen Saldo und keine Abwesenheiten; der Bildschirm schließt sich von selbst. PINs vergibt Admin, Führungskraft (eigenes Team) oder die Person selbst im Profil, sie sind nur einmal lesbar und druckbar. Mitarbeiter:innen brauchen keine E-Mail-Adresse mehr. Kurze Netzausfälle überbrückt das Tablet beim Stempeln (zwei Minuten, mit der richtigen Uhrzeit), längere nicht.
- **Pausen mit Uhrzeit:** Die Stempeluhr merkt sich Beginn und Ende jeder Pause; beim Nachtragen kann man sie angeben oder nur die Minuten eintragen. Die Zeiten stehen im Arbeitszeitnachweis und in der Schnittstelle.
- **AZG-Prüfregeln live und im Monat:** 12 h/60 h Höchstgrenzen, Ø 48 h/17 Wochen, Ruhepause ab 6 h, 11 h Ruhezeit, 36 h Wochenendruhe, Sonn-/Feiertags- und Nachtarbeit, Überlappungen, offene Buchungen. Geprüft wird je Schicht: Nachtdienste über Mitternacht zählen zum Tag des Beginns, Sonn-, Feiertags- und Nachtstunden nach der Uhr. Jede Meldung mit Paragraph.
- **Zeitkonto ab „Zeiterfassung ab“:** Das Eintrittsdatum darf Jahre zurückliegen, das Konto beginnt mit dem Startsaldo am eingestellten Tag. Feiertage verbrauchen keinen Urlaub, halbe Tage zählen einzeln, Krankenstand über drei Tage unterbricht den Urlaub. Wer keine Zeit erfasst (z. B. Inhaber:in), steht nicht in Teamlisten und Exporten. Das gilt auch, wenn er in mehreren Teilen gemeldet wird. Mit Dienstplan-Soll kostet eine Woche Urlaub die geplanten Schichten, nicht zusätzlich die freien Tage. Zur Abgabe erinnert wird nur, wer in dem Monat Zeit erfassen musste.
- **Zeitkonto:** Soll aus Vertrag und Arbeitstagen, Gutschriften für Feiertage (AT-Kalender inkl. beweglicher Feiertage), Urlaub, Krankenstand; Zeitausgleich; Saldo-Fortschreibung über freigegebene Monate; Gleitzeit (10 h), Teilzeit-Mehrarbeit (§ 19d), All-in, „nur Dauer“ (§ 26 Abs 3). Vertragsänderungen gelten ab einem Stichtag, auch mitten im Monat; die Zeit davor rechnet weiter mit dem früheren Vertrag.
- **Urlaubskonto mit Übertrag:** Pro Person einmal den Stand zu einem Monatsersten eintragen (oder mit der Mitarbeiterliste einlesen), ab dann geht der Rest jedes Jahres ins nächste über. Korrekturen (Auszahlung, Vertragswechsel) brauchen einen Grund und stehen im Protokoll. Tage aus dem vorletzten Jahr oder früher werden gekennzeichnet, weil sie verjähren können (§ 4 Abs 5 UrlG); gestrichen wird nichts von selbst. Urlaubsjahr ist das Kalenderjahr, der Anspruch kommt aus dem Vertrag am 1. Jänner. Ohne Stand zählt jedes Jahr für sich. Im Eintrittsjahr zählt je nach Einstellung der volle Anspruch oder bei Eintritt ab 2. Juli ein Zwölftel je begonnenem Monat, auf ganze Tage aufgerundet (§ 2 Abs 4 UrlG).
- **Austritt:** Mit dem letzten Arbeitstag rechnet Fairhours den offenen Urlaub aus (Rest aus Vorjahren voll, laufendes Jahr nach Kalendertagen, § 10 UrlG) und zeigt ihn mit Rechenweg und Stand des Zeitkontos bei der Person, im Export (Blatt „Austritte“), in der E-Mail an die Lohnverrechnung und in der Schnittstelle. Ausbezahlte Beträge rechnet die Lohnsoftware.
- **Teamkalender:** Führungskräfte sehen pro Monat, wer weg ist, samt Anträgen, und die Urlaubskonten aller Personen. Beim Freigeben eines Antrags stehen die Tage, der Rest danach und wer gleichzeitig weg ist. Mitarbeiter:innen sehen nur ihre eigenen Abwesenheiten.
- **Mitarbeiterliste:** Personen aus Excel einfügen oder als Datei laden, Vorschau je Zeile, alle auf einmal anlegen (bis 200). Einladungen gehen nur mit Haken hinaus oder später mit einem Klick auf „Alle einladen“; wer sich noch nie angemeldet hat, kann nochmals eingeladen werden.
- **Registrierung mit Testphase (abgeschaltet, bis `ZEITLY_SIGNUP=1` und die Vertragsunterlagen eingetragen sind):** Firma, Name, E-Mail, Code, fertig. 30 Tage, bis 50 Personen; danach bleiben Ansehen und Exportieren möglich. Besucher:innen sehen dann unter `/` eine Produktseite; neue Firmen sehen auf der Team-Seite ihre ersten fünf Schritte. Details: `ops/RUNBOOK.md`, Abschnitt 9.
- **Heute:** Die Team-Seite zeigt, wer arbeitet, abwesend ist, noch kommt und wer laut veröffentlichtem Plan seit mehr als 15 Minuten fehlt. Wer die Uhr nicht verwendet, steht nicht als fehlend da.
- **Offene Punkte:** Tage ohne Zeiten oder Abwesenheit stehen in der Monatsansicht und beim Team unter „Zu klären“. Einreichen mit Lücken geht nur mit Anmerkung. Führungskräfte beenden vergessene Uhren mit Grund, erinnern auf Knopfdruck per Mail (höchstens einmal am Tag) und geben unauffällige Monate gesammelt frei.
- **Monatsabschluss:** Mitarbeiter:in bestätigt → Führungskraft gibt frei → Export; gesperrte Monate, Wiederöffnen nur mit Grund (protokolliert). Freigegebene Monate behalten ihre Zahlen, auch wenn sich Vertrag oder Einstellungen ändern; das gilt auch nach dem Wiederöffnen, außer der Admin wählt die heutigen Werte; Korrekturen laufen als „Korrektur Vormonate“ in den nächsten offenen Monat.
- **Korrektur beantragen:** In abgeschlossenen Monaten beantragen Mitarbeiter:in oder Führungskraft eine Änderung direkt beim Tag, mit Grund. Wer entscheidet, sieht vorher, was sich an Stunden, Saldo und Auffälligkeiten ändert. Beim Übernehmen wird der Monat in einem Schritt geöffnet, geändert und wieder freigegeben (auch der Folgemonat, wenn eine Woche dorthin reicht und ihre Überstunden sich ändern); die Bestätigung der Person bleibt, der Nachweis nennt die Änderung. Freigegebene Monate ändert nur ein Admin, eingereichte auch die Führungskraft. Auch genehmigter Urlaub wird so storniert.
- **Exporte für Lohnverrechnung & Buchhaltung:** PDF-Arbeitszeitnachweis je Person (§ 26 AZG, Unterschriftsfelder), Excel mit Lohnarten-Importblatt (Codes konfigurierbar), CSV, Projekt-/Kostenstellen-Excel, Versand per E-Mail an die Steuerberatung mit einem Klick. Überstunden sind nach Uhrzeit in 50 % und 100 % getrennt (Nacht, Sonntag, Feiertag), Rufbereitschaft und sonstige bezahlte Abwesenheit haben eigene Lohnarten, und die letzte Woche einer ausgetretenen Person steht im Monat ihres letzten Tages. Ändert sich ein Monat, den die Lohnverrechnung schon hat, enthält der nächste Export die Differenz je Lohnart (Blatt „Korrekturen“, eigene CSV, Text in der E-Mail). Wer Dateien selbst weitergibt, markiert die Monate auf der Export-Seite als exportiert. Die PDFs drucken alle Namen Europas mit der mitgelieferten Schrift Arimo (`public/fonts`, OFL).
- **Prüfmappe für das Arbeitsinspektorat:** Unter Export alle Aufzeichnungen von bis zu zwölf Monaten in einem PDF: Inhaltsverzeichnis, je Person und Monat ein Blatt mit Beginn, Ende, Pausen und Wochensummen, dazu die Liste der Arbeit an Sonn- und Feiertagen (§ 25 ARG). Gründe von Abwesenheiten, Notizen und Salden bleiben draußen. Vor dem Herunterladen zeigt die Seite offene Monate, fehlende Tage, Pausen ohne Uhrzeit und Überschreitungen. Führungskräfte bekommen ihr Team, Admin und Lohnverrechnung alle.
- **Mehrere Firmen, eine Anmeldung:** Wer mit derselben E-Mail-Adresse in mehreren Firmen angelegt ist, etwa eine Steuerberatung mit der Rolle „Lohnverrechnung“ oder Inhaber:innen mehrerer Betriebe, sieht unter „Meine Firmen“ je Monat, welche Firma fertig freigegeben ist, wo noch etwas offen ist und wo es Korrekturen gibt. Fertige Firmen lädt man gemeinsam als ZIP (je Firma ein Ordner mit Excel, Lohnarten-CSV und Korrekturen) und markiert sie in einem Schritt als übernommen. Die Firma wechselt man ohne neuen Code; die Sitzung endet dadurch nicht später. Es gelten in jeder Firma die Rechte des dortigen Kontos, und jeder Zugriff steht im Protokoll dieser Firma. Auf der Export-Seite legt der Admin den Zugang für die Steuerberatung an.
- **Mitarbeiter-Onboarding (digitaler Personalfragebogen):** Admin legt die Person an → sie bekommt automatisch einen Link (14 Tage gültig, ohne Login). Am Handy: Ausweis, e-card, Meldezettel, Bankkarte fotografieren, Felder per Spracheingabe diktieren, KI-Extraktion schlägt Werte vor (werden nur nach Bestätigung übernommen), Prüfung von SV-Nummer, IBAN, Alter (KJBG), Beschäftigungsbewilligung (Drittstaaten). Nach dem Absenden: Zugang zur Zeiterfassung per Mail, Personalstammblatt + ÖGK-Mindestangaben als PDF für die Lohnverrechnung, Übergabe an LV mit einem Klick.
- **Dienstplanung SOLL → IST:** Wochenplaner mit Vorlagen, Kopieren der Vorwoche, AZG-Vorabprüfung vor der Veröffentlichung (Höchstgrenzen, Ruhezeiten, Wochenendruhe), Versand des Plans per Mail. Mitarbeiter:innen übernehmen geplante Tage mit einem Tipp als gearbeitet („wie geplant“), optional nachts automatisch (Negativzeiterfassung) – Abweichungen werden gestempelt oder nachgetragen. Soll-Zeit wahlweise aus Vertrag oder aus dem veröffentlichten Plan. Änderungen an veröffentlichten Schichten sehen Mitarbeiter:innen erst mit der nächsten Veröffentlichung; wer betroffen ist, bekommt eine Mail mit „neu“ und „entfällt“. Beim Kopieren bleiben Abwesenheiten und Feiertage aus, zwei Schichten am Tag werden beide angezeigt.
- **Verfügbarkeit:** Mitarbeiter:innen tragen ein, wann sie nicht können oder gern arbeiten, jede Woche oder an bestimmten Tagen, ganz oder ab/bis zu einer Uhrzeit, ohne einen Grund zu nennen. Für Personen ohne Zugang trägt es die Führungskraft ein. Der Planer zeigt es in der Woche und weist vor dem Veröffentlichen auf Schichten hin, die dagegen geplant sind. Es ist ein Wunsch, keine Abwesenheit.
- **Ersatz finden:** Meldet sich jemand krank, bekommt die Führungskraft eine Mail mit den unbesetzten Schichten; sie stehen auch auf der Teamseite. Zu jeder Schicht zeigt die App, wer im Team sie übernehmen kann: Wer abwesend ist, schon arbeitet oder damit Höchstarbeitszeit oder Ruhezeit verletzen würde, ist ausgeschlossen (mit Grund und Paragraph); Wünsche und offene Anträge sind nur Hinweise. Gereiht wird nach Wunsch, bekanntem Arbeitsort und freien Vertragsstunden. Die Führungskraft teilt direkt ein oder fragt mehrere zugleich per Mail und App; die erste Zusage gilt, der Plan ist sofort für alle Beteiligten aktuell. Nicht geprüft werden Kollektivvertrag, Jugend- und Mutterschutz sowie Qualifikationen.
- **Personalkosten-Budget im Plan:** Kostensatz je Stunde pro Person (nur für Admin/Inhaber sichtbar) und ein Wochenbudget je Mandant. Der Planer zeigt schon beim Planen geplante Stunden, Kosten, Auslastung des Budgets (frei / knapp / über Budget) und markiert Abwesenheiten in der Woche; Schichten auf genehmigten Abwesenheiten erscheinen in der Vorabprüfung als Hinweis.
- **Abteilungen und Personalkosten Plan gegen Ist:** Unter „Kosten“ (nur Admin/Inhaber) teilt man das Team in Abteilungen mit eigenem Wochenbudget und Kostenstelle. Die Seite zeigt je Woche oder Monat, wo jede Abteilung voraussichtlich landet (bis gestern gebuchte Stunden, ab heute der Plan), wie das zum Budget steht und um wie viel Euro das Ist vom Plan abweicht, je Person aufklappbar und als CSV. Personen ohne Kostensatz und geplante Stunden ohne Buchung werden genannt. Im Dienstplan lässt sich eine Abteilung allein ansehen (auch für Führungskräfte, ohne Beträge); bei der Suche nach Ersatz kommt die eigene Abteilung zuerst. Gerechnet wird mit den heutigen Sätzen und Abteilungen, ohne Zuschläge.
- **Agentische Prüfung Arbeitsrecht:** deterministischer Monats-Prüfbericht je Person (Soll/Ist/Saldo, Zuschlagsbuckets, Verstöße mit Paragraph, Empfehlung) plus optionale KI-Einordnung in Klartext für die Übergabe an die Lohnverrechnung.
- **Schnittstelle LV/BH:** REST-API v1 (read-only, Bearer-Schlüssel mit Scopes, je Mandant unter Einstellungen) für Lohnsoftware/Steuerberatung: Mitarbeiter, Personalstammdaten, Buchungen, Abwesenheiten, Dienstplan, Monatswerte – siehe `ops/API.md`.
- **Verwaltung:** Mitarbeiter mit Arbeitszeitmodell, Projekte/Kostenstellen, Abwesenheitsanträge mit Genehmigung, Excel/CSV-Import bestehender Aufzeichnungen (freie Spaltenzuordnung, Vorschau, erkennt schon vorhandene Buchungen, als Ganzes rückgängig), Audit-Log, Löschlauf nach Aufbewahrungsfrist.
- **White-Label & Multi-Mandant:** Logo, Farben, App-Name je Betrieb; Mitarbeiter sehen nur eigene Daten, Vorgesetzte ihr Team, Rolle „Lohnverrechnung“ nur Exporte.
- **Datenschutz by design:** kein GPS, keine Screenshots, Login per E-Mail-Code ohne Passwort, EU-Hosting, 7-Jahres-Aufbewahrung mit automatischer Bereinigung. Rechtspaket (AVV, Datenschutzinfo, Betriebsvereinbarung, Pilotvertrag, Checkliste) unter `deliverables/zeitly/`.

## Fahrplan (nach Vorbild etablierter HR-Suiten)

Noch nicht gebaut, in dieser Reihenfolge sinnvoll:

1. Monatsnachweis digital gegenzeichnen (Mitarbeiter:in und Führungskraft) statt nur einreichen/freigeben.
2. Team-Mitteilungen und Dokumentenablage (z. B. Lohnzettel aus der Lohnverrechnung).
3. Mehrsprachigkeit und Länder-Regelpakete (derzeit Deutsch und österreichisches Arbeitszeitrecht).

Bewusst nicht geplant: eine eigene Lohnverrechnung – dafür gibt es die Schnittstelle zu Lohnsoftware und Steuerberatung.


## Stack

Next.js 14 (App Router, TypeScript strict), Tailwind, Postgres (Supabase) oder PGlite (Tests/Demo), pdf-lib, ExcelJS, Resend, Anthropic SDK (optional: Dokument-Extraktion, Prüfbericht). Docker (standalone, non-root) hinter Traefik, 2 Replikas, Cron-Sidecar für Backups und Housekeeping. Keine externen Skripte, strikte CSP.

## Entwicklung

```bash
pnpm install
pnpm dev:demo        # PGlite in-memory + Demo-Daten, Anmeldecodes werden angezeigt
pnpm test            # Regelwerk (vitest) + Schema (PGlite)
TEST_POSTGRES_URL=postgres://postgres@127.0.0.1:5432/postgres pnpm test   # zusätzlich: gleichzeitige Starts und Stempelungen auf echtem Postgres
pnpm e2e             # Playwright gegen den Production-Build im Demo-Modus
pnpm check           # typecheck + lint + test + build
```

Gegen echtes Postgres: `.env` mit `DATABASE_URL` (siehe `.env.example`); Migrationen laufen automatisch beim Start (`zt_migrations`). Erststart in Produktion mit `ZEITLY_SEED=production` legt die Mandanten MALELU AI und STEINERfood GmbH samt Geschäftsführung an (idempotent, ohne Mailversand; Einladungen später von Hand aus dem Admin-Bereich).

## Struktur

```
src/domain/     Regelwerk (rules.ts), Feiertage, Zeit-Helfer – reine Funktionen, unit-getestet
src/db/         Migrationen (zt_* Tabellen), Treiber-Adapter pg/PGlite, Demo-Seed, Produktions-Seed (MALELU + STEINERfood), Bootstrap
src/lib/        Auth (E-Mail-Code), Sessions, Repos, Monatsbewertung, Exporte, Mail, Audit, Löschkonzept, Onboarding, Dienstplan, API-Schlüssel, KI
src/app/        Login, Mitarbeiter-App (/app), Tablet (/stempeluhr), Verwaltung (/admin), Onboarding (/onboarding/[token]), Rechtstexte, API-Routen (/api, /api/v1)
ops/            Deploy, Backup/Restore, Housekeeping, RUNBOOK.md
e2e/, tests/    Playwright, vitest
```

## Rechtlicher Hinweis

Fairhours unterstützt den Arbeitgeber bei der Aufzeichnungspflicht nach § 26 AZG und zeigt Abweichungen von den gesetzlichen Grenzen. Die Verantwortung für die Einhaltung des Arbeitszeitrechts und die Bewertung von Zuschlägen (Kollektivvertrag) bleibt beim Arbeitgeber bzw. der Lohnverrechnung.
