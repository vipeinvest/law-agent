import Link from 'next/link';
import type { ReactNode } from 'react';
import { env, orderOpen } from '@/lib/env';
import { TRIAL } from '@/lib/trial';
import { HourRuler } from './HourRuler';
import { PublicFrame } from './PublicFrame';
import { Approvals, PhoneClock, TimeSheet, WageSheet, WeekPlan } from './Screens';
import styles from './landing.module.css';

const NOTES: Array<{ title: string; text: string }> = [
  { title: 'Gestempelt am Handy', text: 'Beginn, Ende und Pause kommen von der Stempeluhr. Projekt und Notiz sind freiwillig.' },
  { title: 'Überstunden gezählt', text: 'Was über acht Stunden am Tag oder über eure Wochenarbeitszeit hinausgeht. Ob das 40 oder 38,5 Stunden sind, gibst du einmal an.' },
  { title: 'Pause fehlt', text: 'Lena sieht den Hinweis noch am selben Tag. Im Nachweis steht er mit Paragraph.' },
  { title: 'Feiertag gutgeschrieben', text: 'Der österreichische Kalender ist eingebaut, auch Ostermontag und Fronleichnam.' },
  { title: 'Urlaub beantragt und genehmigt', text: 'Der Antrag läuft über die App. Auch Krankenstand, Zeitausgleich und Pflegefreistellung haben eine eigene Art.' },
  { title: 'Monat abgeschlossen', text: 'Lena bestätigt, die Chefin gibt frei. Wieder öffnen kann ein Admin nur mit Grund, und der wird protokolliert.' },
];

const LIMITS: Array<[string, string, string]> = [
  ['Arbeitszeit am Tag', 'höchstens 12 Stunden', 'AZG § 9'],
  ['Arbeitszeit in der Woche', 'höchstens 60 Stunden', 'AZG § 9'],
  ['Wochenschnitt, sobald 17 Wochen erfasst sind', 'höchstens 48 Stunden', 'AZG § 9'],
  ['Ruhepause bei mehr als 6 Stunden', 'mindestens 30 Minuten', 'AZG § 11'],
  ['Ruhezeit bis zum nächsten Dienst', 'mindestens 11 Stunden', 'AZG § 12'],
  ['Durchgehende Ruhe am Wochenende', 'mindestens 36 Stunden', 'ARG §§ 3, 4'],
];

const STEPS: Array<{ title: string; text: string }> = [
  { title: 'Firma registrieren', text: 'Firmenname, dein Name und deine E‑Mail‑Adresse genügen. Du bekommst einen Code, ein Passwort gibt es nicht.' },
  { title: 'Team einfügen', text: 'Namen und, wo vorhanden, E‑Mail‑Adressen aus Excel kopieren, Vorschau prüfen, anlegen. Wochenstunden, Urlaubstage und Startsaldo kommen mit, wenn sie in der Liste stehen.' },
  { title: 'Einladen', text: 'Mit einem Klick bekommt jede Person ihren Link per E‑Mail. Fairhours läuft im Browser und lässt sich am Startbildschirm ablegen.' },
];

const QUESTIONS: Array<{ q: string; a: ReactNode }> = [
  { q: 'Und wenn auf der Baustelle kein Netz ist?', a: 'Start, Pause und Stopp bleiben am Handy gespeichert und werden mit der richtigen Uhrzeit übertragen, sobald es wieder online ist. Nach mehr als 36 Stunden trägt man die Zeit von Hand nach.' },
  { q: 'Was ist mit Leuten ohne Firmen‑E‑Mail oder eigenes Handy?', a: 'Wer ein Handy hat, bekommt den Link zum Zugang per WhatsApp und trägt die eigene E-Mail-Adresse selbst ein. Alle anderen stempeln an einem gemeinsamen Tablet, etwa in der Küche oder in der Werkstatt: Namen antippen, PIN eingeben, fertig. Auch Urlaub und Zeitausgleich beantragen sie dort. Es genügt ein gewöhnliches Tablet mit Browser und Internet, einen Fingerabdruck speichert Fairhours nicht.' },
  { q: 'Bei uns schreiben manche ihre Stunden noch auf Papier.', a: 'Dann tippst du den Zettel ab: alle offenen Tage einer Person in einem Fenster. Gleiche Zeiten gibst du nur einmal ein.' },
  { q: 'Und wer wenig Deutsch kann?', a: 'Stellt die App und das Tablet auf Englisch, Bosnisch/Kroatisch/Serbisch, Türkisch, Ungarisch oder Rumänisch um. Auch Hinweise auf Pausen und Ruhezeiten erscheinen dann in dieser Sprache. Büro und PDFs bleiben deutsch.' },
  { q: 'Zeichnet Fairhours den Standort auf?', a: 'Nein, es gibt kein GPS. Beim Stempeln wählt man nur einen Ort aus einer Liste, etwa Werkstatt, Telearbeit oder Außendienst.' },
  { q: 'Wer sieht welche Zeiten?', a: 'Mitarbeiter:innen sehen die eigenen, Vorgesetzte die ihres Teams, Admins alle. Für die Lohnverrechnung gibt es eine Rolle, die Zeiten lesen und exportieren und Lohnzettel verteilen, aber keine Zeiten ändern kann.' },
  { q: 'Was, wenn jemand das Ausstempeln vergisst?', a: 'Läuft die Uhr länger als 16 Stunden, fragt Fairhours die Person nach dem Arbeitsende. Du kannst es auch selbst eintragen und schreibst einen Grund dazu.' },
  { q: 'Ich mache die Lohnverrechnung für mehrere Firmen. Was habe ich davon?', a: <>Du meldest dich einmal an und siehst alle Klienten, die Fairhours verwenden, mit ihrem Stand für den Monat. Was freigegeben ist, lädst du in einem Paket, spätere Änderungen kommen als Korrektur. Neue Klienten lädst du mit deinem eigenen Link ein, und sie geben dir beim Registrieren gleich den Zugang. Ob dein Lohnprogramm unsere Datei nimmt, <Link href="/lohnverrechnung">probierst du vorher aus</Link>.</> },
  { q: 'Was passiert mit den Überstunden?', a: 'Das legst du für den Betrieb fest: auszahlen oder als Zeitausgleich am Zeitkonto lassen. Für einzelne Personen oder Monate geht es auch anders. Welche Zuschläge euer Kollektivvertrag verlangt, klärst du mit der Lohnverrechnung.' },
  { q: 'Bei uns gibt es Zuschläge am Abend, am Samstag oder in der Nacht. Wer zählt die Stunden?', a: 'Fairhours. Du gibst einmal die Uhrzeiten aus eurem Kollektivvertrag ein und bekommst jeden Monat die fertigen Stunden je Person für die Lohnverrechnung. Für Handel, Bäckereien und Gastgewerbe sind übliche Zeiten schon als Vorlage da.' },
  { q: 'Und Kilometergeld, Taggeld und Auslagen?', a: 'Fahrten mit dem eigenen Auto, Dienstreisen und Auslagen trägt jede Person am Handy ein, den Beleg fotografiert sie gleich dazu. Du siehst alles durch und gibst es mit einem Klick an die Lohnverrechnung weiter. Du schaltest nur ein, was ihr braucht.' },
  { q: 'Wir arbeiten beim Kunden. Geht der Arbeitsschein auch damit?', a: 'Ja. Deine Leute tragen am Handy ein, was gemacht und verbraucht wurde, und der Kunde unterschreibt gleich am Bildschirm, auch im Keller ohne Netz. Im Büro liegt der Schein als PDF bereit, und du siehst, was noch nicht verrechnet ist.' },
  { q: 'Hilft es auch bei langen Krankenständen?', a: 'Ja. Betriebe mit höchstens 50 Beschäftigten bekommen bei Krankheit ab dem elften Tag einen Teil des weiterbezahlten Entgelts von der AUVA zurück, wenn sie das beantragen. Fairhours zeigt, für welche Krankenstände das infrage kommt und bis wann der Antrag möglich ist.' },
  { q: 'Passt das für Teilzeit, Gleitzeit und All‑in?', a: 'Ja. Wochenstunden, Arbeitstage, Gleitzeit und All‑in stellst du je Person ein. Bei All‑in siehst du außerdem das ganze Jahr, ob das Gehalt die Überstunden noch deckt.' },
  { q: 'Kommen wir wieder an unsere Daten, wenn wir wechseln?', a: 'Ja, jederzeit und ohne uns zu fragen. Inhaber:innen laden alles als eine ZIP‑Datei herunter: Tabellen für Excel, die Dokumente je Person und alle Datensätze in maschinenlesbarer Form.' },
  { q: 'Was macht Fairhours nicht?', a: 'Es rechnet keine Löhne ab und liest keine Chipkarten.' },
];

/** Public start page for visitors without a session. */
export function Landing({ signupHref, loginHref }: { signupHref: string; loginHref: string }) {
  const signup = (
    <Link href={signupHref} className={styles.cta}>
      {TRIAL.days} Tage kostenlos testen
    </Link>
  );
  return (
    <PublicFrame loginHref={loginHref}>
        <section className={styles.hero}>
          <div className={styles.heroGrid}>
            <div className={styles.heroText}>
              <h1>Die Arbeitszeiten deiner Leute, fertig für die Lohn&shy;verrechnung</h1>
              <p>Dein Team stempelt am Handy. Fairhours rechnet Sollstunden, Überstunden und Feiertage und prüft die Zeiten gegen das Arbeitszeitgesetz. Gemacht für österreichische Betriebe mit 5 bis 50 Leuten.</p>
              <div className={styles.action}>
                {signup}
                <span>Keine Zahlungsdaten nötig{env.priceText && `. ${env.priceText}`}</span>
              </div>
            </div>
            <PhoneClock />
          </div>
          <HourRuler />
        </section>

        <section className={styles.month}>
          <div className={styles.inner}>
            <h2>Aus dem Stempeln wird dieser Nachweis</h2>
            <p className={styles.lead}>Ein Auszug aus dem PDF, das Fairhours für jede Person und jeden Monat erstellt. Die Tischlerei Holzer und ihre Leute sind erfunden.</p>
            <div className={styles.monthGrid}>
              <TimeSheet />
              <ol className={styles.notes}>
                {NOTES.map((n, i) => (
                  <li key={n.title}>
                    <span className={styles.mark} aria-hidden>
                      {i + 1}
                    </span>
                    <h3>{n.title}</h3>
                    <p>{n.text}</p>
                  </li>
                ))}
              </ol>
            </div>
          </div>
        </section>

        <section className={styles.office}>
          <div className={`${styles.inner} ${styles.split}`}>
            <div className={styles.copy}>
              <h2>Am Monatsersten siehst du, wer noch fehlt</h2>
              <p>Eingereichte Monate stehen oben. Was in Ordnung ist, gibst du gesammelt frei, den Rest schaust du dir einzeln an.</p>
              <p>Fehlen irgendwo Tage, schickst du mit einem Klick eine Erinnerung. In der E‑Mail stehen genau die offenen Tage. Auf Wunsch erinnert Fairhours jede Woche von selbst.</p>
            </div>
            <Approvals />
          </div>
        </section>

        <section className={styles.payroll}>
          <div className={styles.inner}>
            <div className={styles.payrollCopy}>
              <h2>Was deine Lohnverrechnung bekommt</h2>
              <div>
                <p>Eine Excel-Datei mit fertigen Lohnarten und alle Nachweise als PDF. Beides verschickst du direkt aus Fairhours an die Steuerberatung.</p>
                <p>Die Nummern der Lohnarten stellst du so ein, wie euer Lohnprogramm sie braucht. Dieselben Zeilen gibt es auch als CSV, mit den Spalten und Trennzeichen, die euer Lohnprogramm beim Import erwartet, dazu die Stunden je Projekt.</p>
                <p>Kommt das PDF mit den Lohnzetteln zurück, teilt Fairhours es nach Personen auf. Du prüfst die Zuordnung, danach findet jede Person ihren Zettel in der App.</p>
              </div>
            </div>
            <WageSheet />
          </div>
        </section>

        <section className={styles.limits}>
          <div className={`${styles.inner} ${styles.split}`}>
            <div className={styles.copy}>
              <h2>Diese Grenzen prüft Fairhours</h2>
              <p>Liegt eine Zeit darüber oder darunter, erscheint ein Hinweis bei der Person und bei dir.</p>
              <p>Fragt das Arbeitsinspektorat nach den Aufzeichnungen, lädst du mehrere Monate für das ganze Team als ein PDF herunter.</p>
              <p>
                Wie steht eure bisherige Liste da? <Link href="/stundencheck">Stundenliste gleich hier prüfen</Link>, ohne Anmeldung. Ihr habt noch keine? Dann nehmt unsere <Link href="/stundenliste-vorlage">Excel-Vorlage</Link>.
              </p>
              <p>Einhalten muss sie der Betrieb. Was dein Kollektivvertrag zusätzlich verlangt, klärst du mit der Lohnverrechnung.</p>
            </div>
            <table className={styles.rules}>
              <caption className="sr-only">Geprüfte Grenzen mit Fundstelle im Gesetz</caption>
              <thead className="sr-only">
                <tr>
                  <th scope="col">Regel</th>
                  <th scope="col">Grenze</th>
                  <th scope="col">Gesetz</th>
                </tr>
              </thead>
              <tbody>
                {LIMITS.map(([rule, limit, law]) => (
                  <tr key={rule}>
                    <th scope="row">{rule}</th>
                    <td>{limit}</td>
                    <td>{law}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className={styles.plan}>
          <div className={`${styles.inner} ${styles.planGrid}`}>
            <WeekPlan />
            <div className={styles.copy}>
              <h2>Wenn ihr nach Dienstplan arbeitet</h2>
              <p>Du planst die Woche hier oder fügst euren Plan aus Excel ein. Fairhours prüft sie vor dem Veröffentlichen. Dann geht der Plan per E‑Mail ans Team. Wer mag, holt sich die eigenen Schichten in den Handykalender.</p>
              <p>Fällt jemand aus, siehst du, wer einspringen kann, ohne Höchstarbeitszeit oder Ruhezeit zu verletzen. Du fragst mehrere zugleich, und wer zuerst zusagt, hat die Schicht.</p>
              <p>Lief der Tag wie geplant, übernimmt man ihn mit einem Tipp als Arbeitszeit.</p>
            </div>
          </div>
        </section>

        <section className={styles.start}>
          <div className={styles.inner}>
            <h2>So fängst du an</h2>
            <ol className={styles.steps}>
              {STEPS.map((s, i) => (
                <li key={s.title}>
                  <span className={styles.stepNo} aria-hidden>
                    {i + 1}
                  </span>
                  <h3>{s.title}</h3>
                  <p>{s.text}</p>
                </li>
              ))}
            </ol>

            <h2 className={styles.faqTitle}>Gut zu wissen</h2>
            <dl className={styles.faq}>
              {QUESTIONS.map(({ q, a }) => (
                <div key={q}>
                  <dt>{q}</dt>
                  <dd>{a}</dd>
                </div>
              ))}
              {env.priceText && (
                <div>
                  <dt>Was kostet Fairhours?</dt>
                  <dd>{env.priceText}</dd>
                </div>
              )}
              <div>
                <dt>Wie lange kann ich testen?</dt>
                <dd>{TRIAL.days} Tage, mindestens aber bis zum {TRIAL.untilDay}. des nächsten Monats. So probierst du auch deinen ersten Monatsabschluss samt Unterlagen für die Lohnverrechnung aus.</dd>
              </div>
              <div>
                <dt>Was ist nach dem Test?</dt>
                <dd>Der Test endet von selbst, es wird nichts verrechnet. Deine Daten kannst du weiter ansehen und exportieren, neue Einträge gehen erst wieder mit einem Vertrag{orderOpen() ? ', den du direkt in der App bestellst' : ''}. In der Testphase sind bis zu {TRIAL.people} Personen möglich.</dd>
              </div>
              <div>
                <dt>Wo liegen die Daten?</dt>
                <dd>
                  Alle Dienstleister mit ihrem Standort, auch jener für den E‑Mail‑Versand, stehen im <Link href="/datenschutz">Datenschutz</Link>.
                </dd>
              </div>
            </dl>
          </div>
        </section>

        <section className={styles.closing}>
          <div className={styles.inner}>
            <h2>Fang mit zwei, drei Leuten an</h2>
            <p>Den Rest vom Team holst du dazu, wenn es für euch passt.</p>
            {signup}
          </div>
        </section>
    </PublicFrame>
  );
}
