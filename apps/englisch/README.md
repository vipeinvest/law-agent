# English Explorer

Englisch-Lern-App für die 3. und 4. Klasse Volksschule (Niveau pre-A1 bis A1), mit einer leichteren und einer schwereren Stufe. Das Kind hört ein Wort, tippt das passende Bild an, liest es später und legt es zuletzt aus Buchstaben. Läuft im Browser auf Handy, Tablet und PC, ohne Download, ohne Werbung, ohne Mikrofon. Der Lernstand bleibt im Browser des Geräts.

## Inhalt

12 Themen mit 100 Wörtern und je einem Satzmuster: Colours, Numbers (1–12), Animals, Food, Family, School, My body, Clothes, Weather, At home, Traffic, I can …. Zu jedem Thema gibt es eine Wörterliste zum Anhören und einen kurzen Reim.

Satzmuster: It's …, I've got a …, I like …, This is my …, Can I have the …, please?, Touch your …, I'm wearing …, It's … today, Where is the …?, I go by …, I can ….

## Ablauf einer Mission

1. Höchstens sechs neue Wörter, jedes mit Bild, Ton, Schriftbild, deutscher Bedeutung und Beispielsatz.
2. Dazwischen und danach Abfragen, je nach Lernstand des Wortes:
   - hören und Bild antippen
   - Satz hören und Bild antippen
   - Wort lesen und Bild antippen
   - Bild sehen und das englische Wort wählen
   - Wort aus Buchstaben legen (ab 4. Klasse)
   - Satz aus Wortkärtchen bauen (ab 4. Klasse)
3. Am Ende eine kurze Übersicht und der Hinweis, wie viele Wörter morgen wiederkommen.

Stufen: 3. Klasse ohne Schreiben, 4. Klasse mit Buchstabenlegen, 5. Klasse zusätzlich mit falschen Buchstaben und mehr Satzbau.

## Lernmethoden

Grundlage ist `RECHERCHE.md` in diesem Ordner.

| Regel | Umsetzung |
|---|---|
| Hören vor Lesen vor Schreiben | Rundentyp hängt vom Lernstand des Wortes ab: erst Hören, dann Lesen, zuletzt Legen |
| Bild und Ton zusammen | Jedes Wort hat ein Bild, der Ton startet von selbst und lässt sich langsam wiederholen |
| Abrufen statt Zeigen | Nach der Vorstellung wird jedes Wort sofort abgefragt |
| Wiederholung mit Abstand | Leitner-Kartei mit echten Zeiten: 2 Minuten, 1 Tag, 3 Tage, 7 Tage, 21 Tage |
| Wenige neue Wörter | Höchstens sechs pro Mission, der Rest ist Wiederholung |
| Fehler ohne Strafe | Zweiter Versuch, dann die Lösung mit Ton und Bedeutung. Das Wort kommt in derselben Mission noch einmal |
| Ganze Wendungen | Jedes Wort steht in einem Satzmuster, das gehört und gebaut wird |
| Deutsch nur als Hilfe | Aufgaben auf Englisch, Bedeutung auf Knopfdruck und nach der Antwort |
| Kein Mikrofon | Nachsprechen ohne Bewertung. Spracherkennung würde die Kinderstimme an fremde Server schicken |

## Ton

Der Ton kommt von der englischen Stimme des Geräts (britisch bevorzugt). Hat das Gerät keine, erscheint ein Hinweis und die Wörter stehen zum Lesen da.

Aufgenommene Stimmen lassen sich ohne Umbau nachrüsten: Liegt unter `audio/index.json` eine Liste `{ "set": "v1", "keys": [...] }` und unter `audio/v1/<key>.mp3` die Dateien, spielt die App diese statt der Geräte-Stimme. Die 212 Texte mit ihren Dateischlüsseln liefert `window.__en.texts()` in der Browser-Konsole. Die Aufnahme selbst (zum Beispiel mit dem Werkzeug `apps/bodensee/tools/voice.mjs`) braucht einen API-Schlüssel und kostet etwas. Sie ist noch nicht gemacht.

## Technik

```
src/content.js   Themen, Wörter, Satzmuster, Reime
src/app.js       Lernlogik, Missionen, Ton
build.mjs        baut public/ (Webserver) und dist/artifact.html (Einzeldatei)
tests/smoke.cjs  Playwright-Test (69 Checks)
```

```bash
cd apps/englisch
node build.mjs && node tests/smoke.cjs
```

Deployment wie bei den anderen Spielen: `ops/deploy.sh` auf dem VPS, Vorschlag für die Adresse `englisch.malelu.io`. Noch nicht deployt.

## Grenzen

- Die Bilder sind Emoji. Sie sehen je nach Gerät etwas anders aus, sehr alte Geräte zeigen einzelne nicht.
- Die Geräte-Stimme klingt je nach Gerät unterschiedlich gut. Für verlässliche Aussprache sind aufgenommene Stimmen nötig.
- Der Lehrplan konnte nicht im Wortlaut gelesen werden. Themen und Satzmuster folgen der üblichen Lehrbuchpraxis.
- Wörter und Sätze wurden nicht von einer Englisch-Lehrkraft geprüft.
- Auf echten Geräten und mit Kindern noch nicht erprobt.
