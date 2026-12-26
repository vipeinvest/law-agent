import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { getSession } from '@/lib/auth';
import { env, signupOpen } from '@/lib/env';
import { DEFAULT_THEME } from '@/lib/org';
import { TRIAL } from '@/lib/trial';
import { BrandMark, ThemeStyle } from '@/components/theme';
import { SignupForm } from './SignupForm';

export const metadata: Metadata = { title: 'Firma registrieren' };
export const dynamic = 'force-dynamic';

export default async function SignupPage() {
  if (!signupOpen()) notFound();
  if (await getSession()) redirect('/');
  return (
    <main className="min-h-dvh flex flex-col items-center justify-center p-4 bg-paper">
      <ThemeStyle theme={DEFAULT_THEME} />
      <div className="w-full max-w-md">
        <Link href="/" className="flex justify-center mb-6">
          <BrandMark theme={DEFAULT_THEME} orgName="Fairhours" size="lg" />
        </Link>
        <div className="card p-5 sm:p-6">
          <h1 className="text-xl font-bold mb-1">Firma registrieren</h1>
          <p className="text-sm text-muted mb-5">{TRIAL.days} Tage kostenlos testen. Der Test endet von selbst, Zahlungsdaten brauchen wir keine.</p>
          <SignupForm termsUrl={env.signupTermsUrl} dpaUrl={env.signupDpaUrl} />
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
