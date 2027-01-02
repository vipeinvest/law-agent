'use client';
import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import type { SubsidyCase } from '@/lib/sick-subsidy';
import { whileOpen } from '@/components/after-trial';

function ClaimButtonsOpen({ item }: { item: Pick<SubsidyCase, 'userId' | 'name' | 'from' | 'to' | 'state'> }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [loading, startLoading] = useTransition();
  const [error, setError] = useState<string | null>(null);
  async function mark(status: 'claimed' | 'skipped' | null) {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/sick-claims', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: item.userId, from: item.from, to: item.to, status }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError((await res?.json().catch(() => null))?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.');
    startLoading(() => router.refresh());
  }
  const wait = busy || loading;
  const marked = item.state === 'claimed' || item.state === 'skipped';
  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label={item.name}>
      {!marked && (
        <button className="btn-secondary btn-sm" disabled={wait} onClick={() => mark('claimed')}>
          {wait ? <Spinner /> : 'Beantragt'}
        </button>
      )}
      {(item.state === 'open' || item.state === 'check') && (
        <button className="btn-ghost btn-sm" disabled={wait} onClick={() => mark('skipped')}>
          Nicht beantragen
        </button>
      )}
      {marked && (
        <button className="btn-ghost btn-sm" disabled={wait} onClick={() => mark(null)}>
          Zurücksetzen
        </button>
      )}
      {error && <p className="w-full text-sm text-red-700">{error}</p>}
    </div>
  );
}

export const ClaimButtons = whileOpen(ClaimButtonsOpen);
