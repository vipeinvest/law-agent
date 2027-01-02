'use client';
import Link from 'next/link';
import { useState } from 'react';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';
import { describeDays } from '@/domain/contract';
import { isOver, onlyAway } from '@/domain/plan-weeks';
import { addDays, weekStart } from '@/domain/time';
import { fmtDate } from '@/lib/format';
import type { ListedTime, WeekFromList } from '@/lib/week-from-list';

const clock = (t: string) => t.replace(/^0/, '');
export const describeTimes = (times: ListedTime[]) => times.map((t) => `${describeDays(t.days)} ${clock(t.start)}–${clock(t.end === '00:00' ? '24:00' : t.end)}${t.note ? ` (${t.note})` : ''}`).join(', ');

/** The times of the list as a week of the roster, for people who are there now. */
export const ListedWeek = whileOpen(function ListedWeek({ people, untimed, without, today, week, weeks }: { /** of a plan for more than one: who works when in each, null without an answer */ weeks: Array<{ monday: string; read: () => Promise<{ people: Array<{ userId: string; times: ListedTime[] }>; open: string[]; away: string[] } | null> }>; /** there, but nothing in the plan is a time */ untimed: Array<{ name: string; open: string }>; /** there, but not in the roster */ without: string[]; people: Array<{ id: string; name: string; times: ListedTime[]; open?: string }>; today: string; /** the Monday the list names */ week: string | null }) {
  const [date, setDate] = useState(week ?? addDays(weekStart(today), 7));
  const noted = [...people.filter((p) => p.open), ...untimed];
  const [open, away] = [noted.filter((p) => !onlyAway(p.open!)), noted.filter((p) => onlyAway(p.open!))];
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<WeekFromList | null>(null);
  const [error, setError] = useState('');
  const ahead = weeks.filter((w) => !isOver(w, today));
  const all = ahead.length ? ahead : weeks;
  const [several, setSeveral] = useState<Array<WeekFromList & { open: string[]; away: string[] }> | null>(null);
  /** One week after the other; those that are in already are left out when it is tried again. */
  async function enterAll() {
    setBusy(true);
    setError('');
    const entered: Array<WeekFromList & { open: string[]; away: string[] }> = [];
    let wrong = '';
    for (const w of all) {
      const read = await w.read();
      const res = read && read.people.length ? await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'from_times', date: w.monday, people: read.people }) }).catch(() => null) : null;
      const r = await res?.json().catch(() => null);
      if (!read || (read.people.length && !res?.ok)) {
        wrong = `Woche ab ${fmtDate(w.monday)}: ${r?.error || 'Keine Verbindung.'} Bitte nochmals versuchen, was schon eingetragen ist, kommt nicht doppelt.`;
        break;
      }
      entered.push({ ...(r ?? { monday: w.monday, added: 0, left: 0 }), open: read.open, away: read.away });
    }
    setBusy(false);
    if (wrong) return setError(wrong);
    setSeveral(entered);
  }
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
      {several ? (
        <div role="status" className="text-sm mt-1">
          <p>Als Entwurf eingetragen:</p>
          <ul className="mt-1 space-y-1">
            {several.map((w) => (
              <li key={w.monday} className="[overflow-wrap:anywhere]">
                <Link href={`/admin/dienstplan?w=${w.monday}`} className="underline">Woche ab {fmtDate(w.monday)}</Link>: {w.added === 1 ? '1 Schicht' : `${w.added} Schichten`}
                {w.left > 0 && `, ${w.left} ausgelassen${w.why?.length ? ` (${w.why.join(', ')})` : ''}`}
                {w.open.length > 0 && <span className="text-amber-900">. Nicht dabei: {w.open.join(', ')}</span>}
              </li>
            ))}
          </ul>
          {several.some((w) => w.away.length) && <p className="text-xs text-muted mt-2 [overflow-wrap:anywhere]">Urlaub und Krankenstand kommen nicht mit, die trägst du bei den Abwesenheiten ein: {[...new Set(several.flatMap((w) => w.away))].join(', ')}.</p>}
        </div>
      ) : done ? (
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
          {away.length > 0 && <p className="text-xs text-muted mt-1 [overflow-wrap:anywhere]">Urlaub und Krankenstand kommen nicht mit, die trägst du bei den Abwesenheiten ein: {away.map((p) => `${p.name} (${p.open})`).join(', ')}.</p>}
          {without.length > 0 && <p className="text-xs text-muted mt-1 [overflow-wrap:anywhere]">Nicht dabei, weil ohne eigene Zeiterfassung oder deaktiviert: {without.join(', ')}.</p>}
          <div className="mt-2 flex flex-wrap items-end gap-2">
            {all.length > 1 && <button type="button" className="btn-primary btn-sm" disabled={busy} onClick={enterAll}>{busy ? <Spinner /> : `Alle ${all.length} Wochen eintragen`}</button>}
            {!weeks.length && <label className="text-xs text-muted">Woche mit dem<input type="date" className="input btn-sm block" value={date} onChange={(e) => setDate(e.target.value)} /></label>}
            <button type="button" className="btn-secondary btn-sm" disabled={busy || !date} onClick={enter}>{weeks.length ? `Nur die Woche ab ${fmtDate(date)}` : busy ? <Spinner /> : 'In den Dienstplan eintragen'}</button>
          </div>
          {all.length > 1 && all.length < weeks.length && <p className="text-xs text-muted mt-1">Von heute an: Wochen, die schon vorbei sind, sind bei „Alle“ nicht dabei.</p>}
        </>
      )}
      {error && <p role="alert" className="text-xs text-red-700 mt-1">{error}</p>}
    </div>
  );
});
