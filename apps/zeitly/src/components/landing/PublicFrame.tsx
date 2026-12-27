import Link from 'next/link';
import type { ReactNode } from 'react';
import styles from './landing.module.css';

/** Head and foot of the pages for visitors without a session. */
export function PublicFrame({ loginHref, children }: { loginHref: string; children: ReactNode }) {
  return (
    <div className={styles.page}>
      <a href="#inhalt" className={styles.skip}>
        Zum Inhalt springen
      </a>
      <header className={styles.header}>
        <div className={styles.bar}>
          <Link href="/" className={styles.brand}>
            <span aria-hidden>F</span>Fairhours
          </Link>
          <Link href={loginHref} className={styles.login}>
            Anmelden
          </Link>
        </div>
      </header>

      <main id="inhalt" tabIndex={-1}>
        {children}
      </main>

      <footer className={styles.footer}>
        <div className={styles.bar}>
          <span>Fairhours, Arbeitszeiterfassung für Österreich</span>
          <nav aria-label="Kostenlos für alle">
            <Link href="/stundencheck">Stundenliste prüfen</Link>
            <Link href="/stundenliste-vorlage">Excel-Vorlage</Link>
            <Link href="/nachtzuschlag-gastgewerbe">Nachtzuschlag</Link>
            <Link href="/all-in-rechner">All-in-Rechner</Link>
            <Link href="/lohnverrechnung">Für Lohnbüros</Link>
          </nav>
          <nav aria-label="Rechtliches">
            <Link href="/datenschutz">Datenschutz</Link>
            <Link href="/impressum">Impressum</Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
