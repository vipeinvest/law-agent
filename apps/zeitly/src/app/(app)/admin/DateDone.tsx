'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Spinner } from '@/components/ui';

/** Takes a day in a contract off the list. It can be opened again on the page of the person. */
export const DateDone = whileOpen(DateDoneNow);
function DateDoneNow({ id, label }: { id: string; label: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/contract-dates', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, done: true }) }).catch(() => null);
    if (r?.ok) return router.refresh();
    setBusy(false);
    setError(r ? (await r.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.');
  }
  return (
    <span className="flex flex-wrap items-center gap-2">
      {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
      <button className="btn-secondary btn-sm" onClick={run} disabled={busy} aria-label={`Erledigt: ${label}`}>
        {busy ? <Spinner /> : 'Erledigt'}
      </button>
    </span>
  );
}
