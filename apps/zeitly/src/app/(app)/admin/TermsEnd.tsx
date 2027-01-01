'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Spinner } from '@/components/ui';
import { leaveText } from '@/domain/contract-dates';
import { fmtDate } from '@/lib/format';

/** At the end of a season: everybody whose term ends on the same day leaves on that day. */
export const TermsEnd = whileOpen(TermsEndNow);
function TermsEndNow({ due, ids, names }: { due: string; ids: string[]; names: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!confirm(leaveText(names, fmtDate(due)))) return;
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/contract-dates', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) }).catch(() => null);
    setBusy(false);
    if (r?.ok) return router.refresh();
    setError(r ? (await r.json().catch(() => ({}))).error || 'Nicht gespeichert. Bitte nochmals versuchen.' : 'Keine Verbindung. Bitte nochmals versuchen.');
  }
  return (
    <div className="mt-2">
      <button className="btn-secondary btn-sm" onClick={run} disabled={busy}>
        {busy ? <Spinner /> : `Austritt am ${fmtDate(due)} für ${ids.length === 1 ? names[0] : `alle ${ids.length}`} eintragen`}
      </button>
      {error && <p role="alert" className="text-sm text-red-700 mt-1">{error}</p>}
    </div>
  );
}
