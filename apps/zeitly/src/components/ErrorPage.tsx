'use client';
import { useEffect, useState } from 'react';
import { HTML_LANG, isLang, LANG_COOKIE, type T } from '@/i18n/core';
import { useT } from '@/i18n/client';
import { loadT } from '@/i18n/load';
import { EmptyState } from './ui';

const RELOADED = 'zt:reloaded';

/** Outside of the app's layout nothing has brought a dictionary: take the language this device was used in last. */
export function useDeviceT(): T {
  const given = useT();
  const [own, setOwn] = useState<T | null>(null);
  useEffect(() => {
    const lang = document.cookie.split('; ').find((c) => c.startsWith(`${LANG_COOKIE}=`))?.slice(LANG_COOKIE.length + 1);
    if (given.lang === 'de' && isLang(lang) && !window.location.pathname.startsWith('/admin')) loadT(lang).then((x) => setOwn(() => x), () => undefined);
  }, [given]);
  useEffect(() => {
    if (own) document.documentElement.lang = HTML_LANG[own.lang];
  }, [own]);
  return own ?? given;
}

/** Shown in place of a page that failed. Next's own page is white, English and leads nowhere. */
export function ErrorPage({ error }: { error: Error & { digest?: string } }) {
  const t = useDeviceT();
  useEffect(() => {
    console.error(error);
    // after an update the scripts of the version that is open here are gone; loading anew brings the new one, once
    if (error.name !== 'ChunkLoadError') return;
    try {
      if (Date.now() - Number(sessionStorage.getItem(RELOADED)) < 60_000) return;
      sessionStorage.setItem(RELOADED, String(Date.now()));
      window.location.reload();
    } catch {
      /* no storage: the button does it */
    }
  }, [error]);
  return (
    <div role="alert" data-testid="error-page">
      <EmptyState
        title={t('Das hat gerade nicht geklappt.')}
        text={t('Was du schon gespeichert hast, ist noch da. Versuch es in einer Minute noch einmal.')}
        action={
          <div className="flex flex-wrap gap-2 justify-center">
            <button type="button" className="btn-primary" onClick={() => window.location.reload()}>{t('Nochmal versuchen')}</button>
            <a href="/" className="btn-secondary">{t('Zur Startseite')}</a>
          </div>
        }
      />
      {error.digest && <p className="text-center text-xs text-muted">{t('Fehlernummer {id}', { id: error.digest })}</p>}
    </div>
  );
}

export function NotFoundPage() {
  const t = useDeviceT();
  return <EmptyState title={t('Diese Seite gibt es nicht.')} text={t('Der Link ist vielleicht alt, oder du hast hier keinen Zugriff.')} action={<a href="/" className="btn-primary">{t('Zur Startseite')}</a>} />;
}
