'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus } from 'lucide-react';
import { Spinner } from '@/components/ui';
import type { Employment } from '@/domain/types';
import { whileOpen } from '@/components/after-trial';

/** For whoever runs the company and works shifts too: until now they record no time, so they are not in the roster. */
function JoinRosterOpen({ id, employment, version }: { id: string; employment: Employment; version: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function join() {
    if (!confirm('Du stehst dann im Dienstplan und Fairhours führt für dich eigene Arbeitszeiten und ein Zeitkonto. Ausschalten kannst du das in deinen Stammdaten unter „Mitarbeiter“.')) return;
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/users', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, employment, version }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(res ? ((await res.json().catch(() => null))?.error ?? 'Nicht gespeichert.') : 'Keine Verbindung. Bitte nochmals versuchen.');
    router.refresh();
  }
  return (
    <div className="mt-3 flex flex-wrap items-center gap-3">
      <button type="button" className="btn-ghost btn-sm border border-line" onClick={join} disabled={busy}>
        {busy ? <Spinner /> : <Plus className="w-4 h-4" />} Mich selbst einplanen
      </button>
      {error && (
        <span role="alert" className="text-sm text-red-700">
          {error}
        </span>
      )}
    </div>
  );
}

export const JoinRoster = whileOpen(JoinRosterOpen);
