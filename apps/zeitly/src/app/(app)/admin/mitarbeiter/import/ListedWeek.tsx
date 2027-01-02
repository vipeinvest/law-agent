'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';
import { describeDays } from '@/domain/contract';
import { addDays, weekStart } from '@/domain/time';
import { fmtDate } from '@/lib/format';
import type { ListedTime, WeekFromList } from '@/lib/week-from-list';

const clock = (t: string) => t.replace(/^0/, '');
export const describeTimes = (times: ListedTime[]) => times.map((t) => `${describeDays(t.days)} ${clock(t.start)}–${clock(t.end === '00:00' ? '24:00' : t.end)}`).join(', ');

/** The times of the list as a week of the roster, for people who are there now. */
export const ListedWeek = whileOpen(function ListedWeek({ people, untimed, without, today, week }: { /** there, but nothing in the plan is a time */ untimed: Array<{ name: string; open: string }>; /** there, but not in the roster */ without: string[]; people: Array<{ id: string; name: string; times: ListedTime[]; open?: string }>; today: string; /** the Monday the list names */ week: string | null }) {
  const [date, setDate] = useState(week ?? addDays(weekStart(today), 7));
  const open = [...people.filter((p) => p.open), ...untimed];
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<WeekFromList | null>(null);
  const [error, setError] = useState('');
  async function enter() {
    setBusy(true);
    setError('');
    const res = await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'from_times', date, people: people.map((p) => ({ userId: p.id, times: p.times })) }) }).catch(() => null);
    const r = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(r?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    setDone(r);
  }
  return (
    <div className="mt-3 border border-line rounded-lg p-3" data-testid="staff-week">
      <h3 className="font-semibold text-sm">Aus der Liste in den Dienstplan</h3>
      {done ? (
        <div role="status" className="text-sm mt-1">
          <p>{done.added === 1 ? '1 Schicht ist' : `${done.added} Schichten sind`} in der Woche ab {fmtDate(done.monday)} als Entwurf eingetragen.{done.left > 0 && ` ${done.left} ausgelassen${done.why?.length ? `: ${done.why.join(', ')}` : ''}.`}</p>
          <p className="mt-2 flex flex-wrap items-center gap-2"><Link href={`/admin/dienstplan?w=${done.monday}`} className="btn-secondary btn-sm">Zum Dienstplan</Link><span className="text-xs text-muted">Mit „Weiter kopieren“ gilt sie dort auch für die nächsten Wochen.</span></p>
        </div>
      ) : (
        <>
          <p className="text-xs text-muted mt-1 [overflow-wrap:anywhere]">
            {people.length === 1 ? 'Bei einer Person stehen' : `Bei ${people.length} Personen stehen`} feste Zeiten, z. B. {people[0].name} {describeTimes(people[0].times)}. Als Entwurf: Niemand bekommt eine Nachricht, und du kannst alles noch ändern.
          </p>
          {open.length > 0 && <p className="text-xs text-amber-900 mt-1 [overflow-wrap:anywhere]">Ohne Zeit, daher nicht dabei: {open.map((p) => `${p.name} (${p.open})`).join(', ')}.</p>}
          {without.length > 0 && <p className="text-xs text-muted mt-1 [overflow-wrap:anywhere]">Nicht dabei, weil ohne eigene Zeiterfassung oder deaktiviert: {without.join(', ')}.</p>}
          <div className="mt-2 flex flex-wrap items-end gap-2">
            <label className="text-xs text-muted">Woche mit dem<input type="date" className="input btn-sm block" value={date} onChange={(e) => setDate(e.target.value)} /></label>
            <button type="button" className="btn-secondary btn-sm" disabled={busy || !date} onClick={enter}>{busy ? <Spinner /> : 'In den Dienstplan eintragen'}</button>
          </div>
        </>
      )}
      {error && <p role="alert" className="text-xs text-red-700 mt-1">{error}</p>}
    </div>
  );
});
