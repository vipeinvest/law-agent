import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { signupOpen } from '@/lib/env';
import { publicPage } from '@/lib/public-page';
import { TRIAL } from '@/lib/trial';
import { PublicFrame } from '@/components/landing/PublicFrame';
import frame from '@/components/landing/landing.module.css';
import styles from '../stundenliste-vorlage/template.module.css';
import { NightCalculator } from './NightCalculator';

export const generateMetadata = (): Metadata => ({
  title: 'Nachtarbeitszuschlag im Gastgewerbe berechnen',
  ...publicPage('/nachtzuschlag-gastgewerbe', 'Nachtarbeitszuschlag im Hotel- und Gastgewerbe berechnen', 'Beginn und Ende eintragen und sofort sehen, wie viel Nachtarbeitszuschlag laut Kollektivvertrag für das Hotel- und Gastgewerbe in Österreich zusteht. Kostenlos und ohne Anmeldung.'),
});
export const dynamic = 'force-dynamic';

/** In the pay tables from May 2025 on; whoever uses the page can change it. */
const WHOLE_NIGHT = '28,50';

export default function NightSupplementPage() {
  if (!signupOpen()) notFound();
  return (
    <PublicFrame loginHref="/login">
      <section className={styles.top}>
        <div className={`${frame.inner} [&_h1]:!max-w-none`}>
          <h1>Nachtarbeits&shy;zuschlag im Gastgewerbe berechnen</h1>
          <p>Trag ein, wann der Dienst beginnt und endet. Du siehst für jede Nacht, wie viel laut Kollektivvertrag für das Hotel- und Gastgewerbe dazukommt.</p>
          <p className={styles.free}>Kostenlos und ohne Anmeldung. Was du hier einträgst, bleibt in deinem Browser.</p>
        </div>
      </section>

      <section className="py-8 sm:py-12">
        <div className={frame.inner}>
          <h2 className="sr-only">Dienste einer Woche</h2>
          <NightCalculator amount={WHOLE_NIGHT} />
        </div>
      </section>

      <section className={styles.more}>
        <div className={`${frame.inner} ${styles.columns}`}>
          <div>
            <h2>Drei Zeitfenster, drei Drittel</h2>
            <p>Die Nacht ist geteilt: 0 bis 2, 2 bis 4 und 4 bis 6 Uhr. Für jedes Fenster, in dem gearbeitet wird, gibt es ein Drittel, auch wenn es nur ein paar Minuten sind. Wer um 3:15 Uhr aufhört, bekommt zwei Drittel.</p>
          </div>
          <div>
            <h2>Wer in der Früh beginnt</h2>
            <p>Beginnt der Dienst um 5 Uhr oder später, ist es nur ein Sechstel. Ab 5:30 Uhr gibt es keinen Zuschlag mehr. Das trifft oft die Frühstücksküche.</p>
          </div>
          <div>
            <h2>Woher die Regel kommt</h2>
            <p>
              Aus Abschnitt XV des Kollektivvertrags für das Hotel- und Gastgewerbe. Mit Beispielen erklärt sie die{' '}
              <a href="https://www.wko.at/tourismus-freizeitwirtschaft/serviceplattform-gastronomie-hotellerie/erlaeuterungen-nachtarbeitszuschlag" rel="noopener">
                Wirtschaftskammer
              </a>
              . Den Betrag nennt die Lohnordnung.
            </p>
          </div>
        </div>
      </section>

      <section className={frame.closing}>
        <div className={frame.inner}>
          <h2>Für das ganze Team rechnet das Fairhours</h2>
          <p>Deine Leute stempeln am Handy oder am Tablet in der Küche. Am Monatsende steht der Nachtarbeitszuschlag jeder Person fertig in der Datei für die Lohnverrechnung.</p>
          <Link href="/registrieren" className={frame.cta}>
            {TRIAL.days} Tage kostenlos testen
          </Link>
          <p className={styles.small}>Der Rechner kennt keine Pausen: Eine Pause, die ein ganzes Zeitfenster füllt, zieht er nicht ab. Er ersetzt keine Rechtsberatung.</p>
        </div>
      </section>
    </PublicFrame>
  );
}
