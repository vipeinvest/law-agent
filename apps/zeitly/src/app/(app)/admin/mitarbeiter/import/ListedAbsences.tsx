'use client';
import { useState } from 'react';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';
import { describeDays } from '@/domain/contract';
import type { StaffRow } from '@/lib/staff-import';

type Away = NonNullable<StaffRow['away']>;
export const describeAway = (a: Away) => (a.type === 'training' ? `Berufsschule jeden ${describeDays(a.weekdays ?? [])}` : 'Karenz');
/** The school year ends in July; the last days of it are for everybody to correct. */
const endOfSchool = (from: string) => `${Number(from.slice(0, 4)) + (from.slice(5) > '06-30' ? 1 : 0)}-06-30`;

/** What the list said about days off, entered for people who are there now. */
export const ListedAbsences = whileOpen(function ListedAbsences({ people }: { people: Array<{ id: string; name: string; away: Away }> }) {
  return (
    <div className="mt-3 border border-line rounded-lg p-3" data-testid="staff-away">
      <h3 className="font-semibold text-sm">Aus der Liste: Berufsschule und Karenz</h3>
      <p className="text-xs text-muted mt-1">Mit „Eintragen“ steht es im Kalender und zählt beim Soll richtig. Fällt die Schule in den Ferien aus, die Tage danach entfernen.</p>
      <ul className="mt-2 divide-y divide-line">
        {people.map((p) => <Row key={p.id} {...p} />)}
      </ul>
    </div>
  );
});

function Row({ id, name, away }: { id: string; name: string; away: Away }) {
  const [from, setFrom] = useState(away.from);
  const [to, setTo] = useState(away.to ?? (away.type === 'training' ? endOfSchool(away.from) : ''));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState('');
  async function enter() {
    setBusy(true);
    setError('');
    const res = await fetch('/api/absences', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: id, type: away.type, dateFrom: from, dateTo: to, halfDay: false, note: describeAway(away).split(' jeden')[0], ...(away.weekdays ? { weekdays: away.weekdays } : {}) }) }).catch(() => null);
    const r = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(r?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    setDone(true);
  }
  return (
    <li className="py-2 flex flex-wrap items-end gap-2 text-sm">
      <div className="basis-full sm:basis-56 grow min-w-0 [overflow-wrap:anywhere]">
        <span className="font-medium">{name}</span>
        <span className="block text-xs text-muted">{describeAway(away)}</span>
      </div>
      {done ? <p role="status" className="text-green-700">Eingetragen</p> : (
        <>
          <label className="text-xs text-muted">Von<input type="date" className="input btn-sm block" value={from} onChange={(e) => setFrom(e.target.value)} aria-label={`${name}: von`} /></label>
          <label className="text-xs text-muted">Bis<input type="date" className="input btn-sm block" value={to} min={from} onChange={(e) => setTo(e.target.value)} aria-label={`${name}: bis`} /></label>
          <button type="button" className="btn-secondary btn-sm" disabled={busy || !from || !to} onClick={enter} aria-label={`${describeAway(away)} für ${name} eintragen`}>{busy ? <Spinner /> : 'Eintragen'}</button>
        </>
      )}
      {error && <p role="alert" className="basis-full text-xs text-red-700">{error}</p>}
    </li>
  );
}
