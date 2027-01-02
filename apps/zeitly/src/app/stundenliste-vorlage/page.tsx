import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { toISODate } from '@/domain/time';
import { signupOpen } from '@/lib/env';
import { templateYears } from '@/lib/export/timesheet-template';
import { publicPage } from '@/lib/public-page';
import { TRIAL } from '@/lib/trial';
import { PublicFrame } from '@/components/landing/PublicFrame';
import frame from '@/components/landing/landing.module.css';
import styles from './template.module.css';

/** From October on people look for the next year. */
function years(): [number, number] {
  const today = toISODate(new Date(), 'Europe/Vienna');
  const [now, next] = templateYears(today);
  return today.slice(5, 7) >= '10' ? [next, now] : [now, next];
}

export const generateMetadata = (): Metadata => ({
  title: `Stundenliste ${years()[0]} als Excel-Vorlage`,
  ...publicPage('/stundenliste-vorlage', `Stundenliste ${years()[0]} für Österreich, als Excel-Datei`, 'Kostenlose Excel-Vorlage für die Arbeitszeitaufzeichnung in Österreich: Feiertage, Zeitkonto und Urlaub sind schon drin, und sie weist auf fehlende Pausen und zu kurze Ruhezeiten hin.'),
});
export const dynamic = 'force-dynamic';

/** Days of the file as they look when filled in; the figures are those its formulas give (timesheet-template.test.ts). */
const WEEK: Array<{ day: string; from?: string; to?: string; pause?: string; kind?: string; hours?: string; diff: string; hint?: string }> = [
  { day: 'Mo 4.1.', from: '7:00', to: '16:00', pause: '0:30', hours: '8,50', diff: '+0,50' },
  { day: 'Di 5.1.', from: '7:00', to: '14:30', hours: '7,50', diff: '-0,50', hint: 'Pause unter 30 Minuten.' },
  { day: 'Mi 6.1.', kind: 'Feiertag', diff: '0,00' },
  { day: 'Do 7.1.', from: '7:00', to: '20:30', pause: '1:00', hours: '12,50', diff: '+4,50', hint: 'Mehr als 12 Stunden.' },
  { day: 'Fr 8.1.', from: '6:00', to: '15:00', pause: '0:30', hours: '8,50', diff: '+0,50', hint: 'Weniger als 11 Stunden Ruhe.' },
  { day: 'Mo 11.1.', kind: 'Urlaub', diff: '0,00' },
];

export default function TemplatePage() {
  if (!signupOpen()) notFound();
  const [first, other] = years();
  const file = (year: number) => `/stundenliste-vorlage/stundenliste-${year}.xlsx`;
  return (
    <PublicFrame loginHref="/login">
      <section className={styles.top}>
        <div className={`${frame.inner} ${styles.split}`}>
          <div>
            <h1>Stundenliste {first} für Österreich, als Excel-Datei</h1>
            <p>Ein Blatt für jeden Monat, die Feiertage stehen schon drin. Du trägst Beginn, Ende und Pause ein, die Datei rechnet Stunden, Zeitkonto und Urlaub.</p>
            <div className={styles.buttons}>
              <a href={file(first)} download className={frame.cta}>
                Excel-Datei {first} herunterladen
              </a>
              <a href={file(other)} download className={styles.plain}>
                Datei für {other}
              </a>
            </div>
            <p className={styles.free}>Kostenlos, ohne Anmeldung und ohne Makros. Eine Datei gilt für eine Person.</p>
          </div>
          <div className={styles.sheet}>
            <p>Arbeitszeit Jänner 2027</p>
            <table>
              <thead>
                <tr>
                  {['Tag', 'Beginn', 'Ende', 'Pause', 'Stunden', 'Plus/Minus', 'Hinweis'].map((h) => (
                    <th key={h} scope="col">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {WEEK.map((d) => (
                  <tr key={d.day} className={d.kind ? styles.off : undefined}>
                    <th scope="row">{d.day}</th>
                    {d.kind ? (
                      <td colSpan={4} className={styles.kind}>
                        {d.kind}
                      </td>
                    ) : (
                      <>
                        <td data-label="Beginn">{d.from}</td>
                        <td data-label="Ende">{d.to}</td>
                        <td data-label="Pause">{d.pause}</td>
                        <td data-label="Stunden">{d.hours}</td>
                      </>
                    )}
                    <td data-label="Plus/Minus">{d.diff}</td>
                    <td className={styles.hint}>{d.hint}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section className={styles.more}>
        <div className={`${frame.inner} ${styles.columns}`}>
          <div>
            <h2>Sie sagt dir, wenn etwas nicht passt</h2>
            <p>Fehlt eine Pause, ist ein Tag zu lang oder die Ruhezeit zu kurz, steht es rot daneben. Das Zeitkonto läuft von Monat zu Monat weiter.</p>
          </div>
          <div>
            <h2>Was in die Liste gehört</h2>
            <p>
              Betriebe müssen aufzeichnen, wann die Arbeit beginnt und endet, in der Regel auch die Pausen (AZG § 26). Genaueres steht beim{' '}
              <a href="https://www.usp.gv.at/themen/mitarbeiter-und-gesundheit/urlaub-und-arbeitszeit/weitere-informationen-zu-urlaub-und-arbeitszeit/arbeitszeitaufzeichnungen.html" rel="noopener">
                Unternehmensserviceportal
              </a>
              .
            </p>
            <p>Unten auf jedem Monatsblatt ist Platz für zwei Unterschriften.</p>
          </div>
          <div>
            <h2>Du hast schon eine Liste?</h2>
            <p>
              Wähle die Datei bei <Link href="/stundencheck">Stundenliste prüfen</Link> aus. Du siehst sofort, wo eine Pause fehlt oder ein Tag zu lang ist. Auch das geht ohne Anmeldung, und die Liste bleibt in deinem Browser.
            </p>
          </div>
        </div>
      </section>

      <section className={frame.closing}>
        <div className={frame.inner}>
          <h2>Bei mehreren Leuten geht es ohne Listen schneller</h2>
          <p>Mit Fairhours stempelt dein Team am Handy, und die Lohnverrechnung bekommt am Monatsende eine fertige Datei. Ausgefüllte Dateien aus dieser Vorlage übernimmst du beim Import.</p>
          <Link href="/registrieren" className={frame.cta}>
            {TRIAL.days} Tage kostenlos testen
          </Link>
          <p className={styles.small}>Die Hinweise in der Datei kennen die allgemeinen Grenzen für Erwachsene. Kollektivverträge, Betriebsvereinbarungen und einzelne Branchen haben teils eigene Regeln. Die Vorlage ersetzt keine Rechtsberatung.</p>
        </div>
      </section>
    </PublicFrame>
  );
}
