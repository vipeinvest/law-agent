# Lösch- und Aufbewahrungskonzept „Fairhours" – STEINERfood GmbH

Version 1.1 · Stand [Datum] · Verantwortlicher: STEINERfood GmbH · Auftragsverarbeiter: MALELU AI – Peter Vitzthum

## 1. Zweck und Geltungsbereich

Dieses Konzept legt fest, wie lange die in Fairhours verarbeiteten personenbezogenen Daten aufbewahrt werden, auf welcher Rechtsgrundlage, welches Ereignis die Frist auslöst und wie die Löschung technisch und organisatorisch umgesetzt wird (Art. 5 Abs 1 lit e, Art. 17, Art. 25 DSGVO). Es gilt für alle Daten des Mandanten STEINERfood GmbH in Fairhours einschließlich Backups und Protokollen.

Grundsatz: Arbeitszeitaufzeichnungen sind **Abrechnungsgrundlagen** und als solche **7 Jahre** aufzubewahren; alles, was nicht Abrechnungsgrundlage ist (Anmeldecodes, Logins, Backups), wird so kurz wie möglich gespeichert.

## 2. Fristenübersicht

| Nr. | Datenart | Aufbewahrungsfrist | Rechtsgrundlage der Frist | Fristauslöser (Trigger) | Umsetzung in Fairhours | Art |
|-|----|---|-----|----|------|---|
| 1 | Einmal-Anmeldecodes | 10 Minuten gültig, nach 24 Stunden gelöscht | Datenminimierung Art. 5 Abs 1 lit c, e DSGVO | Erzeugung des Codes | Täglicher Job löscht Codes, die älter als 24 Stunden sind | automatisiert |
| 2 | Anmeldeprotokolle (Zeitpunkt, IP, Browser) | 90 Tage | Art. 6 Abs 1 lit f DSGVO (IT-Sicherheit); Orientierung an Empfehlungen zur Log-Aufbewahrung | Zeitpunkt der Anmeldung | Täglicher Job löscht Einträge älter als 90 Tage | automatisiert |
| 3 | Technische Server-/Fehlerlogs | begrenzt nach Größe, die ältesten werden laufend überschrieben | Art. 6 Abs 1 lit f DSGVO | Größe der Protokolldateien | Protokolle der Container rotieren (Anwendung 5 × 10 MB, Hintergrunddienst 3 × 5 MB) | automatisiert |
| 4 | Datenbank-Backups | 30 Tage rollierend | Art. 32 Abs 1 lit c DSGVO (Wiederherstellbarkeit) | Erstellung des Backups | Tägliche verschlüsselte Sicherung; ältere Dateien löscht derselbe Job [Zweitkopie: dieselbe Frist einstellen] | automatisiert |
| 5 | Sitzungen (Login-Sessions) | 30 Tage ab der Anmeldung | Art. 32 DSGVO | Anmeldung | Danach neue Anmeldung nötig; wird ein Konto deaktiviert, enden alle seine Sitzungen sofort | automatisiert |
| 6 | Arbeitszeitbuchungen (Beginn, Ende, Pausen, Dauer, Art, Arbeitsort, Projekt, Notizen), Dienstplan, vermerkte Anmeldungen fallweise Beschäftigter, Korrekturanträge, Entscheidungen über Überstunden und Korrekturen des Zeitkontos | 7 Jahre ab Ende des Kalenderjahres, in das sie fallen | § 132 Abs 1 BAO (Bücher, Aufzeichnungen und Belege 7 Jahre); § 26 AZG (Aufzeichnungen müssen für die Kontrolle verfügbar sein; Verjährung § 1486 ABGB 3 Jahre, Hemmung § 26 Abs 9 AZG); ASVG-Beitragsgrundlagen; § 76 EStG Lohnkonto | Ende des Kalenderjahres; bei anhängigem Verfahren (Behörde, Gericht) Verlängerung bis zum rechtskräftigen Abschluss (§ 132 Abs 1 BAO letzter Satz) | Jährlicher Löschlauf durch den Inhaber, mit Vorschau (Punkt 5): Datensätze bis zum Stichtag werden gelöscht. Der Saldo läuft mit dem Stand vom Stichtag weiter | manuell / jährlich |
| 7 | Abwesenheiten (Urlaub, ZA, Krankenstand samt Vermerk zum AUVA-Zuschuss, Pflegefreistellung, Sonderurlaub, Fortbildung, unbezahlt, Schlechtwetter) | 7 Jahre ab Ende des Kalenderjahres | wie Nr. 6; UrlG (Urlaubsaufzeichnung § 8 UrlG), EFZG | Ende des Kalenderjahres | mit Nr. 6 im Löschlauf | manuell / jährlich |
| 8 | Monatsabschluss-Bestätigungen (Zeitstempel, IP) | 7 Jahre (mit der Monatsaufzeichnung) | § 26 Abs 2 AZG (Kontrollpflicht des Arbeitgebers bei übertragener Aufzeichnung – Nachweis) | Ende des Kalenderjahres | mit Nr. 6 im Löschlauf | manuell / jährlich |
| 9 | Audit-Log (Änderungsprotokoll zu Buchungen, Abwesenheiten, Stamm-/Vertragsdaten, Exporten, Dokumenten) | 7 Jahre ab Ende des Kalenderjahres des Eintrags | Nachweis der Integrität der Aufzeichnungen (§ 26 AZG, Art. 5 Abs 2 DSGVO) | Ende des Kalenderjahres | Einträge bis zum Stichtag werden im Löschlauf gelöscht; bei anonymisierten Personen werden Name, E-Mail, IP-Adresse und Freitext aus den verbleibenden entfernt | mit Nr. 6 |
| 10 | Vertragsdaten (Wochenstunden, Arbeitstage, Gleitzeit, Urlaubsanspruch, Eintrittsdatum, Salden-Historie, Geburtsdatum bei unter 18-Jährigen) | 7 Jahre nach Ende des Kalenderjahres des Austritts | § 132 BAO; § 76 EStG; Nachweis in arbeitsrechtlichen Streitigkeiten | Austritt des Mitarbeiters | mit Löschlauf nach Ablauf der Frist | manuell / jährlich |
| 11 | Stammdaten (Name, dienstliche E-Mail, Telefonnummer, Personalnummer, Rolle, Abteilung, Kostensatz, Qualifikationen) | Sperre bei Austritt; Anonymisierung 7 Jahre nach Ende des Austrittsjahres | Art. 5 Abs 1 lit e DSGVO; Aufbewahrungspflichten als Rechtfertigung der Weiterspeicherung (Art. 17 Abs 3 lit b) | Austritt (Sperre); Ablauf 7 Jahre (Anonymisierung) | Admin setzt die Person auf „inaktiv" → keine Anmeldung, alle Sitzungen enden; im Löschlauf wird der Name durch „Ehemalige:r Mitarbeiter:in" ersetzt, E-Mail, Personalnummer, Vertragsdaten und Qualifikationen werden entfernt | Sperre manuell oder automatisiert nach eingestellter Frist, Anonymisierung jährlich |
| 12 | Personalfragebogen, hochgeladene Unterlagen, vom Betrieb bereitgestellte Dokumente | bis zur Löschung durch den Betrieb, spätestens mit Nr. 11 [Ausweiskopien: kürzere Frist festlegen und von Hand löschen] | § 132 BAO, § 33 ASVG, AuslBG | Austritt | mit Nr. 11 im Löschlauf vollständig gelöscht | manuell / jährlich |
| 13 | Lohnzettel und Jahreslohnzettel; Zulagen und Prämien; Gehalt bei All-in (für die Deckungsprüfung); Fahrten mit dem eigenen Fahrzeug, Dienstreisen, Auslagen und ihre Belege; Arbeitsscheine samt Unterschrift des Kunden; Rückfragen der Lohnverrechnung und die Antworten | 7 Jahre ab Ende des Jahres, für das sie gelten | § 132 BAO | Ende des Kalenderjahres | mit Nr. 6 im Löschlauf | manuell / jährlich |
| 14 | Verfügbarkeiten | 30 Tage nach dem letzten Tag, für den sie gelten; wöchentliche ohne Ende bis zur Entfernung | Art. 5 Abs 1 lit c, e DSGVO | letzter Tag | Täglicher Job | automatisiert |
| 15 | Anfragen zum Einspringen; Wünsche, eine Schicht abzugeben oder zu tauschen; Vertretungen für Vorgesetzte; Termine im Vertrag | 90 Tage | Art. 5 Abs 1 lit c, e DSGVO | Versand; letzter Tag der Vertretung; Erledigung des Termins (nach dem Austritt der Tag des Termins) | Täglicher Job | automatisiert |
| 16 | Mitteilungen und Lesebestätigungen | 3 Jahre; Hinweise auf Urlaub, der verjähren kann: 7 Jahre ab Ende des Jahres, um das es geht | Verjährung § 1486 ABGB; Nachweis der Aufforderung zum Urlaubsverbrauch (§ 4 Abs 5 UrlG) | Veröffentlichung bzw. Ende des Kalenderjahres | Täglicher Job; Urlaubshinweise mit Nr. 6 im Löschlauf | automatisiert; Urlaubshinweise manuell / jährlich |
| 17 | E-Mail-Protokoll (Empfänger, Betreff, Zeitpunkt), Protokolle von Datenimporten | 1 Jahr | Art. 6 Abs 1 lit f DSGVO | Versand bzw. Import | Täglicher Job | automatisiert |
| 18 | Exporte (CSV, Excel, PDF, ZIP), die Nutzer herunterladen oder per E-Mail erhalten | am Server keine Speicherung; beim Empfänger: in dessen Verantwortung | Art. 5 Abs 1 lit c DSGVO | – | Exporte werden beim Herunterladen erzeugt und nicht abgelegt; E-Mail-Zustellprotokoll beim Versanddienst gemäß dessen Richtlinie [prüfen: Resend Standard 30 Tage?] | – |
| 19 | Daten des gesamten Mandanten bei Vertragsende | Export 30 Tage, danach vollständige Löschung; Backups nach weiteren max. 30 Tagen überschrieben | § 10 AVV; Art. 28 Abs 3 lit g DSGVO | Beendigung des Hauptvertrags | Inhaber lädt den Gesamtexport herunter („Einstellungen → Alle Daten herunterladen"); der Auftragsverarbeiter merkt die Löschung vor (in der Testphase können das Inhaber auch selbst: „Einstellungen → Firma löschen"); alle Personen mit Zugang sehen den Tag in der App, Inhaber, die schon angemeldet waren, bekommen eine Erinnerung und nach der Löschung die Bestätigung per E-Mail. Als Nachweis bleiben Name und Kürzel der Firma, Zahl der Personen und Buchungen sowie der Tag der Löschung 3 Jahre gespeichert, dazu ein Jahr der Versand der Bestätigung | automatisiert nach Vormerkung |
| 20 | Verzeichnis der Jugendlichen: Wohnort, Art der Beschäftigung, gesetzliche Vertretung | 2 Jahre nach dem 18. Geburtstag oder dem Austritt, frühestens 2 Jahre nach der letzten Änderung | § 26 Abs 2 KJBG | 18. Geburtstag bzw. Austritt | Täglicher Job; bei einer Aufbewahrungssperre erst nach deren Ende | automatisiert |

Hinweis zur 7-Jahres-Frist: Die Frist läuft ab Ende des Kalenderjahres, auf das sich die Aufzeichnung bezieht (§ 132 Abs 1 BAO). Beispiel: Buchungen aus 2026 dürfen frühestens am 1.1.2034 gelöscht werden. Bei anhängigen Abgaben-, Sozialversicherungs-, Verwaltungsstraf- oder Gerichtsverfahren, für die die Aufzeichnungen von Bedeutung sind, ist die Löschung bis zum Abschluss auszusetzen.

Den Löschlauf bestimmt der Verantwortliche: Betrifft ein solches Verfahren einzelne Personen, setzt ein Admin bei ihnen vorher eine **Löschsperre** (Mitarbeiter → Person → Stammdaten, mit Grund): Der Lauf lässt dann alle ihre Aufzeichnungen stehen, bis die Sperre aufgehoben wird. Betrifft das Verfahren den ganzen Betrieb oder einen Zeitraum, führt er den Lauf bis zum Abschluss **nicht** aus.

## 3. Löschmethoden

| Methode | Beschreibung | Anwendung |
|---|---|---|
| **Physische Löschung** | Datensatz wird aus der Datenbank entfernt (DELETE); Backups überschreiben sich nach 30 Tagen | Anmeldecodes, Anmeldeprotokolle, Sitzungen; Buchungen, Abwesenheiten, Dienstplan, Monate, Lohnzettel und Protokoll nach Fristablauf; Dokumente und Personalfragebogen; Gesamtmandant bei Vertragsende |
| **Anonymisierung** | Personenbezug wird unwiederbringlich entfernt: Name → „Ehemalige:r Mitarbeiter:in", E-Mail, Telefonnummer, Personalnummer, Vertragsdaten, IP-Adressen und Notizen entfernt, auch in freigegebenen Monaten und im Änderungsprotokoll | Personen, deren Austritt vor dem Stichtag liegt |
| **Sperre** | Konto inaktiv, keine Anmeldung; Daten für berechtigte Rollen weiterhin lesbar; Änderungen nur durch berechtigte Rollen mit Protokoll | ausgeschiedene Mitarbeiter während der Aufbewahrungsfrist (Art. 18 DSGVO „Einschränkung der Verarbeitung") |

## 4. Offboarding-Prozess (Austritt eines Mitarbeiters)

| Schritt | Wann | Wer | Was |
|---|---|---|---|
| 1 | Vor dem letzten Arbeitstag | Vorgesetzte / Mitarbeiter | Offene Buchungen des laufenden Monats vervollständigen; Resturlaub und Zeitsaldo prüfen (Grundlage für Urlaubsersatzleistung § 10 UrlG und Zeitausgleichsabgeltung) |
| 2 | Letzter Arbeitstag | Mitarbeiter | Letzten Monat bestätigen; unter „Profil" die eigenen Aufzeichnungen bzw. die vollständige Datenauskunft (ZIP) herunterladen – bitte bei der Austrittsbesprechung darauf hinweisen |
| 3 | Letzter Arbeitstag (spätestens Folgetag) | Admin | Letzten Arbeitstag in den Vertragsdaten eintragen (Urlaub und Zeitkonto werden bis dahin abgerechnet) **und** den Zugang beenden: Die Übersicht zeigt Ausgetretene, die sich noch anmelden können. Unter Einstellungen → „Zugang nach dem Austritt" kann der Betrieb festlegen, dass Fairhours den Zugang nach einer Frist selbst beendet (ausgenommen Inhaber); ohne diese Einstellung geschieht es nur von Hand. Teams neu zuordnen, wenn die Person Vorgesetzte war |
| 4 | Innerhalb von 14 Tagen | Admin / Lohnverrechnung | Export des letzten Monats für die Endabrechnung; Datenauskunft der Person (Mitarbeiter → Person → Stammdaten) für den Personalakt |
| 5 | Laufend | – | Daten bleiben gesperrt gespeichert (Aufbewahrungsfrist); Zugriff Inhaber/Admin und Lohnverrechnung; die bisherigen Vorgesetzten sehen nur Zeiten und Abwesenheiten der Person |
| 6 | Jänner des Jahres nach Ablauf der 7 Jahre | Inhaber | Jährlicher Löschlauf (siehe Punkt 5) anonymisiert die Person und löscht ihre Unterlagen und alten Datensätze |
| 7 | Auf Verlangen | Admin | Auskunft (Art. 15) oder Übermittlung der Aufzeichnungen (§ 26 Abs 8 AZG) auch nach Austritt: Mitarbeiter → Person → Stammdaten → „Datenauskunft" lädt alles zur Person als ZIP |

Sonderfall Löschersuchen (Art. 17) eines ausgeschiedenen Mitarbeiters: Es ist zu antworten, dass die Arbeitszeitaufzeichnungen aufgrund gesetzlicher Aufbewahrungspflichten (Art. 17 Abs 3 lit b DSGVO iVm § 132 BAO) bis [Datum] aufbewahrt werden müssen; nicht aufbewahrungspflichtige Daten (z. B. Notizen, Anmeldeprotokolle) werden sofort gelöscht.

## 5. Jährlicher Löschlauf (Verantwortlicher)

1. **Termin:** jeweils im Jänner, Verantwortung: Inhaber STEINERfood (Vertretung: [Name]). Sobald Aufzeichnungen ihre Frist überschritten haben, weist Fairhours Inhaber auf der Übersicht darauf hin.
2. **Vorschau:** „Einstellungen → Datenschutz: Aufbewahrung & Löschlauf" zeigt den Stichtag, die Anzahl der Buchungen, Abwesenheiten, Lohnzettel und Protokolleinträge davor sowie die Personen, die anonymisiert werden, und jene mit Löschsperre.
3. **Verfahren prüfen:** Ist ein Verfahren anhängig, für das Aufzeichnungen aus diesem Zeitraum von Bedeutung sind, bei den betroffenen Personen eine Löschsperre setzen (Setzen und Aufheben werden protokolliert); betrifft es den ganzen Betrieb, den Lauf bis zum Abschluss nicht durchführen und den Grund dokumentieren.
4. **Sichern:** Bei Bedarf vorher „Alle Daten herunterladen". Der Lauf lässt sich nicht rückgängig machen.
5. **Durchführung:** Nur Inhaber können den Lauf starten und bestätigen ihn in einem eigenen Dialog. Er läuft ganz oder gar nicht: Personen mit Austritt bis zum Stichtag werden anonymisiert, ältere Datensätze gelöscht. **Nachweis** ist der Eintrag im Protokoll mit Zeitpunkt, ausführender Person und Anzahl der Datensätze (ohne Namen); für die Datenschutzdokumentation einen Ausdruck ablegen.
6. **Backups:** Gelöschte Daten verschwinden spätestens 30 Tage nach dem Lauf aus allen Sicherungen. Wird innerhalb dieser Frist eine Sicherung eingespielt, die älter ist als der Lauf, informiert der Auftragsverarbeiter den Verantwortlichen und der Lauf ist zu wiederholen.

## 6. Pflichten der Beteiligten

| Beteiligter | Pflicht |
|---|---|
| **STEINERfood GmbH (Verantwortlicher)** | Austritt eintragen und Konto deaktivieren; jährlichen Löschlauf durchführen, bei anhängigen Verfahren Löschsperren setzen oder den Lauf aussetzen; Frist für Ausweiskopien festlegen; eigene Exporte (Personalakt, Lohnverrechnung) nach eigenem Löschkonzept behandeln; Löschersuchen beantworten |
| **MALELU AI (Auftragsverarbeiter)** | Automatisierte Löschjobs betreiben und überwachen; Backup-Aufbewahrung von 30 Tagen sicherstellen; Löschfunktionen bereitstellen; auf Weisung löschen; bei Vertragsende Export und Löschbestätigung; Änderungen an Fristen nur nach Weisung |
| **Vorgesetzte** | Keine Kopien von Teamauswertungen außerhalb von Fairhours aufbewahren, die über den Zweck hinausgehen; lokale Exporte nach Verwendung löschen |
| **Lohnverrechnung** | Exporte nach Übernahme in das Lohnprogramm gemäß eigener Aufbewahrungsregel (7 Jahre) ablegen; keine zusätzlichen Kopien |

## 7. Überprüfung

Dieses Konzept wird jährlich (gemeinsam mit dem Löschlauf) sowie bei Änderungen der Rechtslage, der Verarbeitungszwecke oder der technischen Umsetzung überprüft. Letzte Überprüfung: [Datum], durch [Name].

---
Muster, keine Rechtsberatung – vor Verwendung durch Rechtsberatung prüfen lassen.
