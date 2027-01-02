'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { PhoneCall } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

/** Takes days on call that are over into the own records. */
export function BookDuties({ dates }: { dates: string[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/oncall', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dates }) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r?.ok) return setError(t.msg(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')));
    router.refresh();
  }
  return (
    <div>
      <button className="btn-secondary btn-sm" onClick={run} disabled={busy} data-testid="book-duties">
        {busy ? <Spinner /> : <PhoneCall className="w-4 h-4" />} {dates.length === 1 ? t('Rufbereitschaft eintragen') : t('{n} Tage Rufbereitschaft eintragen', { n: dates.length })}
      </button>
      {error && (
        <p className="text-sm text-red-700 mt-1" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
