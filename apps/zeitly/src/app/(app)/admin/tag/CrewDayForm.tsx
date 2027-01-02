'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Car, History, Plus, Trash2 } from 'lucide-react';
import { PlaceSelect, usePlaces } from '@/components/places';
import { Card, Field, Spinner } from '@/components/ui';
import { layDay } from '@/domain/crew-parts';
import { addDays, formatMinutes } from '@/domain/time';
import type { EntryLocation } from '@/domain/types';
import { projectLabel } from '@/domain/project-label';
import type { CrewBefore, CrewPerson } from '@/lib/crew-day';
import { fmtDate } from '@/lib/format';

interface Part {
  key: number;
  type: 'work' | 'travel';
  start: string;
  end: string;
  pause: string;
  location: EntryLocation;
  projectId: string;
  drivers: string[];
  /** By train, bus or taxi. */
  nobody: boolean;
}
const net = (p: Part) => (p.start && p.end ? Math.max(0, layDay([p])[0].to - layDay([p])[0].from - (Number(p.pause) || 0)) : 0);
let keys = 0;

export function CrewDayForm({ date, today, people, before, projects }: { date: string; today: string; people: CrewPerson[]; before: CrewBefore | null; projects: Array<{ id: string; code: string; name: string }> }) {
  const router = useRouter();
  const { list } = usePlaces();
  const site: EntryLocation = list.includes('field') ? 'field' : list[0];
  const blank = (type: Part['type'], last?: Part): Part => ({ key: ++keys, type, start: last?.end ?? '', end: '', pause: '', location: last?.location ?? site, projectId: last?.projectId ?? '', drivers: last?.drivers ?? [], nobody: last?.nobody ?? false });
  const [who, setWho] = useState<string[]>([]);
  const [parts, setParts] = useState<Part[]>([{ key: 0, type: 'work', start: '', end: '', pause: '', location: site, projectId: '', drivers: [], nobody: false }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // what was entered stays when the date changes; somebody who types it is not interrupted after the first digit
  const [day, setDay] = useState(date);
  const asked = useRef<string | null>(null);
  useEffect(() => {
    // the page changed by itself, with "back" for example
    if (asked.current !== date) setDay(date);
    asked.current = null;
  }, [date]);
  useEffect(() => {
    if (day === date || !day || day > today || day < '2000') return;
    const wait = setTimeout(() => {
      asked.current = day;
      router.push(`/admin/tag?d=${day}`);
    }, 500);
    return () => clearTimeout(wait);
  }, [day, date, today, router]);
  const free = people.filter((p) => !p.state);
  const chosen = free.filter((p) => who.includes(p.id));
  const set = (key: number, change: Partial<Part>) => {
    setError(null);
    setParts((all) => all.map((p) => (p.key === key ? { ...p, ...change } : p)));
  };
  const toggle = (ids: string[], id: string, on: boolean) => (on ? [...ids, id] : ids.filter((x) => x !== id));
  const timed = parts.filter((p) => p.start && p.end);
  const laid = layDay(timed);
  /** Said where a part ends on the next day or is wholly on it, or lies before the one above: nobody should enter a night by mistake. */
  const nextDay = (p: Part) => {
    const i = timed.indexOf(p);
    const at = laid[i];
    // entered after an evening, but it lies before it
    if (at && i > 0 && at.from < laid[i - 1].from && laid[i - 1].to >= 1080) return `Zählt am ${fmtDate(date, { weekday: true, year: false })} vor der Arbeit um ${timed[i - 1].start}`;
    return !at || at.to <= 1440 ? null : `${at.from >= 1440 ? 'Am' : 'Endet am'} ${fmtDate(addDays(date, 1), { weekday: true, year: false })}`;
  };
  const total = parts.reduce((n, p) => n + net(p), 0);
  const driving = parts.reduce((n, p) => n + (p.type === 'travel' ? net(p) : 0), 0);

  function likeBefore(b: CrewBefore) {
    setWho(b.userIds.filter((id) => free.some((p) => p.id === id)));
    setParts(b.parts.map((p) => ({ key: ++keys, type: p.type, start: p.start, end: p.end, pause: p.breakMinutes ? String(p.breakMinutes) : '', location: p.location, projectId: projects.some((x) => x.id === p.projectId) ? p.projectId! : '', drivers: p.drivers, nobody: p.type === 'travel' && !p.drivers.length })));
    setDone(null);
    setError(null);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setDone(null);
    const on = (p: Part) => p.drivers.filter((id) => chosen.some((x) => x.id === id));
    for (const p of parts) {
      if (!p.start || !p.end) return setError('Bei einem Teil fehlt Beginn oder Ende.');
      if (p.type === 'travel' && !p.nobody && !on(p).length) return setError(`Fahrt ${p.start} bis ${p.end}: Bitte angeben, wer gefahren ist.`);
    }
    setBusy(true);
    const body = { date, userIds: chosen.map((p) => p.id), parts: parts.map((p) => ({ type: p.type, start: p.start, end: p.end, breakMinutes: Number(p.pause) || 0, location: p.location, projectId: p.projectId || null, drivers: p.type === 'travel' && !p.nobody ? on(p) : [] })) };
    const res = await fetch('/api/entries/crew', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung.');
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error || 'Speichern fehlgeschlagen.');
    setDone(`Eingetragen für ${chosen.map((p) => p.name).join(', ')}.`);
    setWho([]);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4 max-w-3xl" noValidate>
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Datum" htmlFor="crew-date">
          <input id="crew-date" type="date" className="input" value={day} max={today} onChange={(e) => {
            setDay(e.target.value);
            setDone(null);
            setError(null);
          }} />
        </Field>
        {before && (
          <button type="button" className="btn-secondary" onClick={() => likeBefore(before)}>
            <History className="w-4 h-4 shrink-0" /> Wie am {fmtDate(before.date, { weekday: true, year: false })}
          </button>
        )}
      </div>

      <Card
        title="Wer war dabei?"
        action={
          free.length > 1 && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => setWho(chosen.length === free.length ? [] : free.map((p) => p.id))}>
              {chosen.length === free.length ? 'Niemand' : 'Alle'}
            </button>
          )
        }
      >
        <ul className="grid gap-x-4 sm:grid-cols-2 text-sm">
          {people.map((p) => (
            <li key={p.id}>
              <label className={`flex items-start gap-2 py-2 ${p.state ? 'text-muted' : 'cursor-pointer'}`}>
                <input type="checkbox" className="mt-1" disabled={!!p.state} checked={!p.state && who.includes(p.id)} onChange={(e) => setWho(toggle(who, p.id, e.target.checked))} />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {p.name}
                  {(p.state || p.booked.length > 0) && <span className="block text-xs text-muted">{p.state ?? `schon gebucht: ${p.booked.join(', ')}`}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      </Card>

      <Card title="Was war an diesem Tag?">
        <ol className="space-y-3 text-sm">
          {parts.map((p, i) => {
            const name = `${i + 1}. Teil`;
            return (
              <li key={p.key} className="rounded-lg border border-line p-3 space-y-2" data-testid="crew-part">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex gap-1" role="group" aria-label={`Art, ${name}`}>
                    {(['work', 'travel'] as const).map((type) => (
                      <button key={type} type="button" className={`tab ${p.type === type ? 'tab-active' : ''}`} aria-pressed={p.type === type} onClick={() => set(p.key, { type })}>
                        {type === 'work' ? 'Arbeit' : 'Fahrt'}
                      </button>
                    ))}
                  </div>
                  <span className="flex items-center gap-1 tabular-nums text-muted">
                    {net(p) > 0 && `${formatMinutes(net(p))} h`}
                    {parts.length > 1 && (
                      <button type="button" className="btn-ghost btn-sm" aria-label={`${name} entfernen`} onClick={() => setParts(parts.filter((x) => x.key !== p.key))}>
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <Field label="Beginn" htmlFor={`crew-${p.key}-start`}>
                    <input id={`crew-${p.key}-start`} type="time" className="input !px-2" value={p.start} onChange={(e) => set(p.key, { start: e.target.value })} />
                  </Field>
                  <Field label="Ende" htmlFor={`crew-${p.key}-end`}>
                    <input id={`crew-${p.key}-end`} type="time" className="input !px-2" value={p.end} onChange={(e) => set(p.key, { end: e.target.value })} />
                  </Field>
                  <Field label="Pause (min)" htmlFor={`crew-${p.key}-pause`}>
                    <input id={`crew-${p.key}-pause`} type="number" min={0} max={600} step={5} inputMode="numeric" placeholder="0" className="input !px-2" value={p.pause} onChange={(e) => set(p.key, { pause: e.target.value })} />
                  </Field>
                </div>
                {nextDay(p) && <p className="text-xs text-amber-800">{nextDay(p)}</p>}
                <div className="grid sm:grid-cols-2 gap-2">
                  <Field label="Ort" htmlFor={`crew-${p.key}-place`}>
                    <PlaceSelect id={`crew-${p.key}-place`} value={p.location} onChange={(location) => set(p.key, { location })} />
                  </Field>
                  <Field label="Projekt / Kostenstelle" htmlFor={`crew-${p.key}-project`}>
                    <select id={`crew-${p.key}-project`} className="input" value={p.projectId} onChange={(e) => set(p.key, { projectId: e.target.value })}>
                      <option value="">Kein Projekt</option>
                      {projects.map((x) => (
                        <option key={x.id} value={x.id}>
                          {projectLabel(x)}
                        </option>
                      ))}
                    </select>
                  </Field>
                </div>
                {p.type === 'travel' && (
                  <fieldset>
                    <legend className="font-medium">Wer ist gefahren?</legend>
                    <p className="text-xs text-muted">Alle anderen sind mitgefahren. Erwachsene dürfen so über 12 Stunden am Tag und 60 in der Woche kommen (AZG § 20b).</p>
                    <div className="flex flex-wrap gap-x-4">
                      {chosen.map((x) => (
                        <label key={x.id} className="flex items-center gap-2 py-2 cursor-pointer">
                          <input type="checkbox" checked={!p.nobody && p.drivers.includes(x.id)} onChange={(e) => set(p.key, { drivers: toggle(p.drivers, x.id, e.target.checked), nobody: false })} /> {x.name}
                        </label>
                      ))}
                      <label className="flex items-center gap-2 py-2 cursor-pointer">
                        <input type="checkbox" checked={p.nobody} onChange={(e) => set(p.key, { nobody: e.target.checked, drivers: [] })} /> Niemand (Bahn, Bus, Taxi)
                      </label>
                    </div>
                  </fieldset>
                )}
              </li>
            );
          })}
        </ol>
        {parts.length < 10 && (
          <div className="mt-3 flex flex-wrap gap-2">
            <button type="button" className="btn-secondary btn-sm" onClick={() => setParts([...parts, blank('work', parts[parts.length - 1])])}>
              <Plus className="w-4 h-4" /> Arbeit
            </button>
            <button type="button" className="btn-secondary btn-sm" onClick={() => setParts([...parts, blank('travel', parts[parts.length - 1])])}>
              <Car className="w-4 h-4" /> Fahrt
            </button>
          </div>
        )}
        {total > 0 && (
          <p className="mt-3 text-sm" data-testid="crew-total">
            {formatMinutes(total)} h pro Person{driving > 0 && `, davon ${formatMinutes(driving)} h Fahrt`}
          </p>
        )}
      </Card>

      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {done && (
        <p role="status" className="text-sm bg-emerald-50 text-emerald-900 rounded-lg p-3">
          {done}
        </p>
      )}
      {(!day || day > today) && <p className="text-sm text-muted">{day ? 'Eintragen geht erst, wenn der Tag da ist.' : 'Bitte ein Datum wählen.'}</p>}
      <button className="btn-primary w-full sm:w-auto" disabled={busy || !chosen.length || day !== date}>
        {busy ? <Spinner /> : !chosen.length ? 'Bitte auswählen, wer dabei war' : chosen.length === 1 ? 'Für 1 Person eintragen' : `Für ${chosen.length} Personen eintragen`}
      </button>
    </form>
  );
}
