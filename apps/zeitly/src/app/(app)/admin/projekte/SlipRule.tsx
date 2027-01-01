'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useAfterTrial } from '@/components/after-trial';

/** Trades with work at the customer's: whether people have it signed on the phone. */
export function SlipRule({ on: stored, open }: { on: boolean; /** Not billed yet. */ open: number }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [on, setOn] = useState(stored);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function change(workSlips: boolean) {
    setOn(workSlips);
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workSlips }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setOn(!workSlips);
      return setError(d?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.');
    }
    router.refresh();
  }
  if (over && !on) return null;
  return (
    <section className="card p-4 sm:p-5 mt-4 space-y-3" data-testid="slip-rule">
      <h2 className="font-semibold">Arbeitsscheine</h2>
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={on} disabled={busy || over} onChange={(e) => change(e.target.checked)} />
        <span>Kunden unterschreiben vor Ort am Handy. Deine Leute tragen ein, was gemacht und verbraucht wurde, und die Stunden sind schon vorgeschlagen.</span>
      </label>
      {(on || open > 0) && (
        <p className="text-sm">
          <Link className="text-brand font-medium hover:underline" href="/admin/arbeitsscheine">{open > 0 ? `${open === 1 ? 'Ein Arbeitsschein ist' : `${open} Arbeitsscheine sind`} noch nicht verrechnet` : 'Arbeitsscheine ansehen'}</Link>
        </p>
      )}
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    </section>
  );
}
