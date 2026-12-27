import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { adviserOf } from '@/lib/adviser';
import { getSession } from '@/lib/auth';
import { env, signupOpen } from '@/lib/env';
import { DEFAULT_THEME } from '@/lib/org';
import { publicPage } from '@/lib/public-page';
import { TRIAL } from '@/lib/trial';
import { LANDING_DESCRIPTION } from '@/components/landing/metadata';
import { BrandMark, ThemeStyle } from '@/components/theme';
import { SignupForm } from './SignupForm';

/** The link of a payroll office is personal and stays out of the search. */
export const generateMetadata = ({ searchParams }: { searchParams: { lohn?: string | string[] } }): Metadata => ({
  title: 'Firma registrieren',
  ...publicPage('/registrieren', 'Fairhours für deinen Betrieb ausprobieren', LANDING_DESCRIPTION, !searchParams.lohn),
});
export const dynamic = 'force-dynamic';

export default async function SignupPage({ searchParams }: { searchParams: { lohn?: string | string[] } }) {
  if (!signupOpen()) notFound();
  const token = typeof searchParams.lohn === 'string' ? searchParams.lohn : null;
  const adviser = token ? await adviserOf(await getDb(), token) : null;
  const s = await getSession();
  if (s && !adviser) redirect('/');
  return (
    <main className="min-h-dvh flex flex-col items-center justify-center p-4 bg-paper">
      <ThemeStyle theme={DEFAULT_THEME} />
      <div className="w-full max-w-md">
        <Link href="/" className="flex justify-center mb-6">
          <BrandMark theme={DEFAULT_THEME} orgName="Fairhours" size="lg" />
        </Link>
        <div className="card p-5 sm:p-6">
          <h1 className="text-xl font-bold mb-1">Firma registrieren</h1>
          {s ? (
            <>
              <p className="text-sm mb-4 [overflow-wrap:anywhere]">
                Du bist gerade als {s.user.name} bei {s.org.name} angemeldet. Willst du über den Link von {adviser!.name} eine neue Firma anlegen, melde dich zuerst ab und öffne ihn dann noch einmal.
              </p>
              <div className="flex flex-wrap gap-2">
                <Link href="/" className="btn-primary">
                  Zurück zu {s.org.name}
                </Link>
                <form action="/api/auth/logout" method="post">
                  <button className="btn-secondary">Abmelden</button>
                </form>
              </div>
            </>
          ) : (
            <>
          <p className="text-sm text-muted mb-5">{TRIAL.days} Tage kostenlos testen, mindestens bis zum {TRIAL.untilDay}. des nächsten Monats, damit dein erster Monatsabschluss dabei ist. Der Test endet von selbst, Zahlungsdaten brauchen wir keine.</p>
          {token && !adviser && <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4">Der Einladungslink gilt nicht mehr. Registrieren kannst du dich trotzdem, den Zugang für deine Lohnverrechnung legst du später selbst an.</p>}
          <SignupForm termsUrl={env.signupTermsUrl} dpaUrl={env.signupDpaUrl} adviser={token && adviser ? { token, name: adviser.name, email: adviser.email } : null} />
            </>
          )}
        </div>
        <p className="text-sm text-muted text-center mt-6">
          Schon dabei?{' '}
          <Link href="/login" className="underline">
            Anmelden
          </Link>
        </p>
        <p className="text-xs text-muted text-center mt-3">
          <Link href="/datenschutz" className="underline">
            Datenschutz
          </Link>{' '}
          ·{' '}
          <Link href="/impressum" className="underline">
            Impressum
          </Link>
        </p>
      </div>
    </main>
  );
}
