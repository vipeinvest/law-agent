'use client';
import { useState } from 'react';
import { LanguageSelect } from '@/components/LanguageSelect';
import { useT } from '@/i18n/client';
import { tk, type Lang } from '@/i18n/core';

/** The own language. The whole page is loaded again: menu, texts and the copy for offline use all change with it. */
export function LanguageChoice({ lang }: { lang: Lang }) {
  const t = useT();
  const [value, setValue] = useState(lang);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(next: Lang) {
    setValue(next);
    setBusy(true);
    setError(null);
    const res = await fetch('/api/me', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ lang: next }) }).catch(() => null);
    if (res?.ok) return window.location.reload();
    setBusy(false);
    setValue(lang);
    setError(t.msg((await res?.json().catch(() => null))?.error || tk('Nicht gespeichert: Keine Verbindung.')));
  }
  return (
    <>
      <LanguageSelect value={value} onChange={save} disabled={busy} />
      {error && (
        <p role="alert" className="text-sm text-red-700 mt-2">
          {error}
        </p>
      )}
      <p className="text-xs text-muted mt-3">{t('Verbindlich ist die deutsche Fassung. E-Mails kommen in deiner Sprache und auf Deutsch, PDFs nur auf Deutsch.')}</p>
    </>
  );
}
