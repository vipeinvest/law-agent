import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { FileRow } from '@/domain/payroll-file';
import { signupOpen } from '@/lib/env';
import { DEFAULT_PAYROLL_CODES, wageRows } from '@/lib/export/wages';
import { fmtMonth } from '@/lib/format';
import { publicPage } from '@/lib/public-page';
import { SAMPLE_ITEMS, sampleMonth, sampleMonths } from '@/lib/sample-month';
import { PublicFrame } from '@/components/landing/PublicFrame';
import frame from '@/components/landing/landing.module.css';
import styles from '../stundenliste-vorlage/template.module.css';
import { TryFile } from './TryFile';

export const generateMetadata = (): Metadata => ({
  title: 'Für Lohnverrechnung und Steuerberatung',
  ...publicPage('/lohnverrechnung', 'Nimmt dein Lohnprogramm die Datei von Fairhours?', 'Importdatei mit einem erfundenen Monat ausprobieren: Spalten, Trennzeichen und Lohnarten so einstellen, wie dein Lohnprogramm sie braucht. Kostenlos und ohne Anmeldung.'),
});
export const dynamic = 'force-dynamic';

/** Those of the invented month; a holiday is not in every one. */
const KEYS = ['normal', 'mehrarbeit', 'ot50', 'vacation', 'sick', 'holiday', 'remoteDays', 'balanceEnd'];

export default function PayrollOfficePage() {
  if (!signupOpen()) notFound();
  const months = sampleMonths().map(([y, m]) => {
    const { org, data } = sampleMonth(y, m);
    // pay items have no key of their own in the app; here they get one, so that their number can be changed as well
    const rows: FileRow[] = wageRows(org, data).map((r) => ({ ...r, key: r.key ?? SAMPLE_ITEMS.find((i) => i.label === r.label)!.key }));
    return { key: `${y}-${String(m).padStart(2, '0')}`, label: fmtMonth(y, m), rows, people: data.employees.map((e) => ({ pn: e.user.personnel_no!, name: e.user.name })) };
  });
  const codes = [...KEYS.map((key) => ({ key, code: DEFAULT_PAYROLL_CODES[key].code, label: DEFAULT_PAYROLL_CODES[key].label })), ...SAMPLE_ITEMS.map(({ key, code, label }) => ({ key, code, label }))];
  return (
    <PublicFrame loginHref="/login">
      <section className={styles.top}>
        <div className={`${frame.inner} [&_h1]:!max-w-none`}>
          <h1>Nimmt dein Lohnprogramm unsere Datei?</h1>
          <p>Bei Fairhours bestimmst du, welche Spalten die Importdatei hat. Probier es mit einem erfundenen Monat aus: einstellen, herunterladen, bei einem Testklienten importieren.</p>
          <p className={styles.free}>Kostenlos und ohne Anmeldung. Was du hier einträgst, bleibt in deinem Browser.</p>
        </div>
      </section>

      <section className={`${frame.tool} bg-paper py-8 sm:py-12`}>
        <div className={frame.inner}>
          <h2 className="sr-only">Importdatei einstellen</h2>
          <TryFile months={months.map(({ key, label, rows }) => ({ key, label, rows }))} codes={codes} people={months[0].people} />
        </div>
      </section>

      <section className={styles.more}>
        <div className={`${frame.inner} ${styles.columns}`}>
          <div>
            <h2>Alles andere steht im Excel</h2>
            <p>Summen je Person, Abwesenheiten mit erstem und letztem Tag, Ein- und Austritte, jeder einzelne Tag.</p>
            <p>
              <a href={`/lohnverrechnung/Lohnverrechnung_Muster_${months[0].key}.xlsx`} download>
                Excel-Datei für {months[0].label} herunterladen
              </a>
            </p>
          </div>
          <div>
            <h2>Korrekturen kommen als Differenz</h2>
            <p>Korrigiert ein Klient einen Monat, den du schon übernommen hast, steht im nächsten Export, was sich je Lohnart geändert hat. Selbst vergleichen musst du nichts.</p>
          </div>
          <div>
            <h2>Fragen stellst du beim Tag</h2>
            <p>Du siehst den Monat jeder Person Tag für Tag, kannst aber nichts daran ändern. Passt etwas nicht, schreibst du die Frage dazu, und der Klient antwortet dort.</p>
          </div>
        </div>
      </section>

      <section className={frame.closing}>
        <div className={frame.inner}>
          <h2>Einmal anmelden, alle Klienten sehen</h2>
          <p>Registrier zuerst deine Kanzlei. Auf der Exportseite steht dann „Klienten einladen“ mit deinem eigenen Link. Wer sich darüber registriert, wird gleich gefragt, ob du den Zugang zur Lohnverrechnung bekommst.</p>
          <Link href="/registrieren" className={frame.cta}>
            Kanzlei registrieren
          </Link>
        </div>
      </section>
    </PublicFrame>
  );
}
