'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

/** Asks for the confirmation of a month that was approved without one, or changed since. */
export function ConfirmMonth({ year, month, approvedAt, why }: { year: number; month: number; approvedAt: string; why: string }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function confirmMonth() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/periods', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'countersign', year, month, approvedAt }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(t.msg(res ? (await res.json().catch(() => ({}))).error || tk('Speichern fehlgeschlagen.') : tk('Nicht bestätigt: Keine Verbindung zum Server.')));
    router.refresh();
  }
  return (
    <section className="card p-4 mb-4 border-brand/30" data-testid="confirm-month">
      <h2 className="font-semibold">{t('Stimmen diese Zeiten?')}</h2>
      <p className="text-sm text-muted mt-1 max-w-prose">{why} {t('Prüfe die Tage unten. Stimmt etwas nicht, beantrage dort eine Korrektur, statt zu bestätigen.')}</p>
      {error && (
        <p className="text-sm text-red-700 mt-2" role="alert">
          {error}
        </p>
      )}
      <button className="btn-primary mt-3" onClick={confirmMonth} disabled={busy}>
        {busy ? <Spinner /> : t('Zeiten sind richtig')}
      </button>
    </section>
  );
}
