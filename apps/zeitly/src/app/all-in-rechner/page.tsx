import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { signupOpen } from '@/lib/env';
import { publicPage } from '@/lib/public-page';
import { TRIAL } from '@/lib/trial';
import { PublicFrame } from '@/components/landing/PublicFrame';
import frame from '@/components/landing/landing.module.css';
import styles from '../stundenliste-vorlage/template.module.css';
import { AllInCalculator } from './AllInCalculator';

export const generateMetadata = (): Metadata => ({
  title: 'All-in-Rechner: Deckt das Gehalt die Überstunden?',
  ...publicPage('/all-in-rechner', 'All-in-Rechner: Deckt das Gehalt die Überstunden?', 'Gehalt, Grundgehalt und Überstunden eintragen und sofort sehen, ob ein All-in-Gehalt in Österreich für das Jahr reicht oder was nachzuzahlen ist. Kostenlos und ohne Anmeldung.'),
});
export const dynamic = 'force-dynamic';

export default function AllInPublicPage() {
  if (!signupOpen()) notFound();
  return (
    <PublicFrame loginHref="/login">
      <section className={styles.top}>
        <div className={`${frame.inner} [&_h1]:!max-w-none`}>
          <h1>
            Deckt das <span className="whitespace-nowrap">All-in</span>-Gehalt die Überstunden?
          </h1>
          <p>Einmal im Jahr muss der Betrieb das nachrechnen. Trag Gehalt und Überstunden ein. Du siehst, bis wann das Gehalt reicht und was am Jahresende fehlt.</p>
          <p className={styles.free}>Kostenlos und ohne Anmeldung. Was du hier einträgst, bleibt in deinem Browser.</p>
        </div>
      </section>

      <section className="py-8 sm:py-12">
        <div className={frame.inner}>
          <h2 className="sr-only">Gehalt und Überstunden</h2>
          <AllInCalculator />
        </div>
      </section>

      <section className={styles.more}>
        <div className={`${frame.inner} ${styles.columns}`}>
          <div>
            <h2>So wird gerechnet</h2>
            <p>Was im Monat über dem Grundgehalt liegt, mal zwölf, ist für Überstunden da. Eine Überstunde kostet das Grundgehalt geteilt durch den Überstundenteiler, dazu 50 oder 100 % Zuschlag.</p>
          </div>
          <div>
            <h2>Wenn es nicht reicht</h2>
            <p>Dann ist die Differenz nachzuzahlen. Geprüft wird das Kalenderjahr, wenn im Vertrag kein anderer Zeitraum steht. Beachte die Fristen in deinem Kollektivvertrag.</p>
          </div>
          <div>
            <h2>Was im Vertrag stehen muss</h2>
            <p>
              Das Grundgehalt als Betrag. Fehlt er, gilt das übliche Grundgehalt für diese Arbeit, und es kann schneller zu einer Nachzahlung kommen. Mehr dazu bei der{' '}
              <a href="https://www.wko.at/arbeitszeit/all-in-vereinbarung-12-stunden-tag" rel="noopener">
                Wirtschaftskammer
              </a>{' '}
              und der{' '}
              <a href="https://wien.arbeiterkammer.at/beratung/arbeitundrecht/arbeitsvertraege/unfaireklauselninarbeitsvertraegen/All-in-Vertraege.html" rel="noopener">
                Arbeiterkammer
              </a>
              .
            </p>
          </div>
        </div>
      </section>

      <section className={frame.closing}>
        <div className={frame.inner}>
          <h2>Mit Fairhours siehst du es das ganze Jahr</h2>
          <p>Deine Leute erfassen ihre Zeiten am Handy. Fairhours zählt die Überstunden mit und zeigt bei jeder Person mit All-in, wie viele noch Platz haben, bevor es teuer wird.</p>
          <Link href="/registrieren" className={frame.cta}>
            {TRIAL.days} Tage kostenlos testen
          </Link>
          <p className={styles.small}>Der Rechner gilt für Vollzeit und zwölf Gehälter, ohne Zulagen und höhere Zuschläge. Ob ein All-in auch Stunden über 10 am Tag oder 50 in der Woche umfasst, hängt vom Vertrag ab. Der Rechner ersetzt keine Rechtsberatung.</p>
        </div>
      </section>
    </PublicFrame>
  );
}
