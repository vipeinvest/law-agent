'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import type { Person } from './ImportWizard';

const AT_ONCE = 200;

/** Whose the lines of a list are: a person of the company, somebody new, or nobody to take over. */
export type Choice = string | 'new' | 'skip' | '';

/** The names in the list that the company does not have like this; `names` null: the list belongs to one person and does not say who. */
export function NewPeople({ names, users, weekly, fromMonthStart, onChoose, onCreated }: { names: Array<{ name: string; choice: Choice }> | null; users: Person[]; weekly: string; /** the list reaches into this month, so its days count */ fromMonthStart: boolean; onChoose: (name: string, choice: Choice) => void; onCreated: (ids: string[]) => void }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const missing = names ? names.filter((n) => n.choice === 'new').map((n) => n.name) : name.trim() ? [name.trim()] : [];

  async function create() {
    setBusy(true);
    setError(null);
    const ids: string[] = [];
    let failed: string | null = null;
    for (let i = 0; i < missing.length && !failed; i += AT_ONCE) {
      const res = await fetch('/api/admin/users/import', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        // with a column for the hours a number in the name is part of it: "Lehrling 1"
        body: JSON.stringify({ table: { headers: ['Name', 'Wochenstunden'], rows: missing.slice(i, i + AT_ONCE).map((n) => [n, '']) }, columns: { name: 0, weeklyHours: 1 }, fromMonthStart, dryRun: false }),
      }).catch(() => null);
      const d = await res?.json().catch(() => null);
      if (!res?.ok || !d) failed = d?.error || 'Keine Verbindung. Bitte nochmals versuchen.';
      else {
        ids.push(...d.ids);
        failed = d.rows.find((r: { error?: string }) => r.error)?.error ?? (d.created ? null : 'Diese Person gibt es schon.');
      }
    }
    setBusy(false);
    setError(failed);
    if (!ids.length) return;
    setName('');
    onCreated(ids);
    router.refresh();
  }

  if (names && !names.length) return null;
  return (
    <div className="rounded-lg bg-paper px-3 py-3 mb-4 text-sm" data-testid="new-people">
      {names ? (
        <>
          <p className="font-semibold">Wer ist das?</p>
          <ul className="max-h-96 overflow-y-auto mt-1">
            {names.map((n) => (
              <li key={n.name} className="flex flex-col sm:flex-row sm:items-center gap-x-3 gap-y-1 py-1.5">
                <span className="sm:w-1/3 [overflow-wrap:anywhere]">{n.name ? `„${n.name}“` : 'Zeilen ohne Namen'}</span>
                <select className="input sm:max-w-xs" aria-label={n.name ? `Wer ist „${n.name}“?` : 'Zu wem gehören die Zeilen ohne Namen?'} value={n.choice} onChange={(e) => onChoose(n.name, e.target.value)} disabled={busy}>
                  {!n.choice && <option value="">– bitte wählen –</option>}
                  {n.name && <option value="new">Neue Person anlegen</option>}
                  {users.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                  <option value="skip">Nicht übernehmen</option>
                </select>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <label className="block max-w-sm">
          <span className="label">Neue Person anlegen</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Vor- und Nachname" autoComplete="off" />
        </label>
      )}
      {(!names || missing.length > 0) && (
        <>
          <p className="text-xs text-muted mt-2">
            Neue Personen bekommen {weekly} pro Woche und fünf Wochen Urlaub, ihr Zeitkonto beginnt {fromMonthStart ? 'am Ersten dieses Monats' : 'heute'}. Das änderst du bei der Person. Eingeladen wird noch niemand.
          </p>
          <button className="btn-primary btn-sm mt-3" onClick={create} disabled={busy || !missing.length}>
            {busy ? <Spinner /> : !names || missing.length === 1 ? 'Person anlegen' : `${missing.length} Personen anlegen`}
          </button>
        </>
      )}
      {error && (
        <p role="alert" className="text-red-700 mt-2">
          {error}
        </p>
      )}
    </div>
  );
}
