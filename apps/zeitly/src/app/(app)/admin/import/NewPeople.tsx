'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { listKey, personKeys } from '@/domain/person-keys';
import type { Person } from './ImportWizard';

/** People in the list that the company does not have yet; `names` null: the list belongs to one person and does not say who. */
export function NewPeople({ names, users, weekly, fromMonthStart, onCreated }: { names: string[] | null; users: Person[]; weekly: string; /** the list reaches into this month, so its days count */ fromMonthStart: boolean; onCreated: (ids: string[]) => void }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const known = new Set(users.flatMap(personKeys));
  const missing = names ? [...new Map(names.filter((n) => n && !known.has(listKey(n))).map((n) => [listKey(n), n])).values()] : name.trim() ? [name.trim()] : [];

  async function create() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/users/import', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ table: { headers: ['Name'], rows: missing.map((n) => [n]) }, columns: { name: 0 }, fromMonthStart, dryRun: false }),
    }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok || !d) return setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    if (!d.created) return setError(d.rows[0]?.error || 'Diese Person gibt es schon.');
    setName('');
    onCreated(d.ids);
    router.refresh();
  }

  if (names && !missing.length) return null;
  return (
    <div className="rounded-lg bg-paper px-3 py-3 mb-4 text-sm" data-testid="new-people">
      {names ? (
        <p className="[overflow-wrap:anywhere]">
          Noch nicht angelegt: <strong>{missing.join(', ')}</strong>
        </p>
      ) : (
        <label className="block max-w-sm">
          <span className="label">Neue Person anlegen</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Vor- und Nachname" autoComplete="off" />
        </label>
      )}
      <p className="text-xs text-muted mt-1">
        Neue Personen bekommen {weekly} pro Woche und fünf Wochen Urlaub, ihr Zeitkonto beginnt {fromMonthStart ? 'am Ersten dieses Monats' : 'heute'}. Das änderst du bei der Person. Eingeladen wird noch niemand.
      </p>
      {error && (
        <p role="alert" className="text-red-700 mt-2">
          {error}
        </p>
      )}
      <button className="btn-primary btn-sm mt-3" onClick={create} disabled={busy || !missing.length}>
        {busy ? <Spinner /> : !names || missing.length === 1 ? 'Person anlegen' : `${missing.length} Personen anlegen`}
      </button>
    </div>
  );
}
