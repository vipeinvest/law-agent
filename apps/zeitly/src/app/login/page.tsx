import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { getSession } from '@/lib/auth';
import { nextPath } from '@/lib/next-path';
import { env, signupOpen } from '@/lib/env';
import { DEFAULT_THEME, getOrgBySlug, orgTheme } from '@/lib/org';
import { BrandMark, ThemeStyle } from '@/components/theme';
import { QueueLoginHint } from '@/components/QueuePanel';
import { I18nProvider } from '@/i18n/client';
import { loadDict } from '@/i18n/load';
import { getT } from '@/i18n/server';
import { LoginForm } from './LoginForm';

/** The page speaks the language chosen on this device, otherwise the browser's. */
export const generateMetadata = async (): Promise<Metadata> => ({ title: (await getT())('Anmelden') });
export const dynamic = 'force-dynamic';

export default async function LoginPage({ searchParams }: { searchParams: { org?: string; next?: string } }) {
  const session = await getSession();
  const next = nextPath(searchParams.next);
  if (session) redirect(next ?? '/');
  const db = await getDb();
  const org = searchParams.org ? await getOrgBySlug(db, searchParams.org) : null;
  const theme = org ? orgTheme(org) : DEFAULT_THEME;
  const name = org?.theme?.appName || org?.name || 'Fairhours';
  let demoAccounts: Array<{ email: string; name: string; role: string; org: string }> = [];
  if (env.demo) {
    const { rows } = await db.query<{ email: string; name: string; role: string; org: string }>(`select u.email, u.name, u.role, o.name as org from zt_users u join zt_orgs o on o.id = u.org_id where u.active and u.email is not null and o.plan <> 'trial' order by o.name, u.role, u.name`);
    demoAccounts = rows;
  }
  const t = await getT();
  return (
    <I18nProvider lang={t.lang} dict={await loadDict(t.lang)}>
      <main className="min-h-dvh flex flex-col items-center justify-center p-4 bg-paper">
        <ThemeStyle theme={theme} />
        <div className="w-full max-w-sm">
          <div className="flex justify-center mb-6">
            <BrandMark theme={theme} orgName={name} size="lg" />
          </div>
          <div className="card p-6">
            <h1 className="text-xl font-bold mb-1">{t('Anmelden')}</h1>
            <p className="text-sm text-muted mb-5">{t('Kein Passwort nötig: Du bekommst einen Einmalcode per E-Mail.')}</p>
            <QueueLoginHint />
            <LoginForm orgSlug={org?.slug ?? null} next={next} demoAccounts={demoAccounts} />
          </div>
          {!org && signupOpen() && (
            <p className="text-sm text-muted text-center mt-6">
              {t('Neu bei Fairhours?')}{' '}
              <Link href="/registrieren" className="underline">
                {t('Firma registrieren')}
              </Link>
            </p>
          )}
          <p className="text-xs text-muted text-center mt-6">
            <Link href="/datenschutz" className="underline">
              {t('Datenschutz')}
            </Link>{' '}
            ·{' '}
            <Link href="/impressum" className="underline">
              {t('Impressum')}
            </Link>
            {!org && <span> · Fairhours by MALELU</span>}
          </p>
        </div>
      </main>
    </I18nProvider>
  );
}
