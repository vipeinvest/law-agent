import type { Metadata } from 'next';
import Link from 'next/link';
import { DEFAULT_THEME } from '@/lib/org';
import { BrandMark, ThemeStyle } from '@/components/theme';
import { I18nProvider } from '@/i18n/client';
import { loadDict } from '@/i18n/load';
import { getT } from '@/i18n/server';
import { JoinForm } from './JoinForm';

export const generateMetadata = async (): Promise<Metadata> => ({ title: (await getT())('Dein Zugang'), referrer: 'no-referrer' });
export const dynamic = 'force-dynamic';

/** For people whose address the company does not have: they enter it themselves. The link behind it stands after the #. */
export default async function JoinPage() {
  const t = await getT();
  return (
    <I18nProvider lang={t.lang} dict={await loadDict(t.lang)}>
      <main className="min-h-dvh flex flex-col items-center justify-center p-4 bg-paper">
        <ThemeStyle theme={DEFAULT_THEME} />
        <div className="w-full max-w-sm">
          <div className="flex justify-center mb-6">
            <BrandMark theme={DEFAULT_THEME} orgName="Fairhours" size="lg" />
          </div>
          <div className="card p-6">
            <JoinForm />
          </div>
          <p className="text-xs text-muted text-center mt-6">
            <Link href="/datenschutz" className="underline">
              {t('Datenschutz')}
            </Link>{' '}
            ·{' '}
            <Link href="/impressum" className="underline">
              {t('Impressum')}
            </Link>
          </p>
        </div>
      </main>
    </I18nProvider>
  );
}
