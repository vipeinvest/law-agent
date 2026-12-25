'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { X } from 'lucide-react';
import type { Availability } from '@/domain/availability';
import { availabilityText, fmtDate, WEEKDAYS_LONG } from '@/lib/format';
import { Badge, Field, Spinner } from './ui';

/** Entries about when somebody can work, and the form for a new one; `userId` when a manager enters it for a person. */
export function AvailabilityEditor({ items, today, userId }: { items: Availability[]; today: string; userId?: string }) {
  const router = useRouter();
  const empty = { kind: 'no' as 'no' | 'yes', weekly: true, weekday: 1, from: today, to: today, allDay: true, start: '', end: '' };
  const [v, setV] = useState(empty);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const id = (name: string) => `av-${userId ?? 'me'}-${name}`;

  async function send(method: 'POST' | 'DELETE', body: unknown, what: string) {
    setBusy(what);
    setMsg(null);
    const res = await fetch('/api/availability', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setBusy(null);
    if (!res?.ok) {
      setMsg({ ok: false, text: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' });
      return null;
    }
    router.refresh();
    return d;
  }
  async function add(e: FormEvent) {
    e.preventDefault();
    const d = await send('POST', { userId, kind: v.kind, weekday: v.weekly ? v.weekday : null, from: v.weekly ? null : v.from, to: v.weekly ? null : v.to, start: v.allDay ? null : v.start || null, end: v.allDay ? null : v.end || null }, 'add');
    if (!d) return;
    const planned = d.planned as Array<{ date: string; start: string; end: string }>;
    setV({ ...empty, kind: v.kind, weekly: v.weekly });
    setMsg(
      planned.length
        ? { ok: false, text: `Eingetragen. Für ${planned.slice(0, 3).map((p) => `${fmtDate(p.date, { weekday: true, year: false })} ${p.start}–${p.end}`).join(', ')}${planned.length > 3 ? ` und ${planned.length - 3} weitere Termine` : ''} ${userId ? 'ist die Person' : 'bist du'} aber schon eingeteilt. Das gilt weiter, bis der Plan geändert wird${userId ? '' : ', bitte sprich mit deiner Führungskraft'}.` }
        : { ok: true, text: `Eingetragen: ${v.kind === 'no' ? 'kann nicht' : 'arbeitet gern'}, ${availabilityText(d.availability)}.` },
    );
  }

  return (
    <div className="space-y-4">
      {items.length > 0 && (
        <ul className="divide-y divide-line text-sm" data-testid="availability-list">
          {items.map((a) => (
            <li key={a.id} className="py-2 flex items-center justify-between gap-3">
              <span className="min-w-0">
                <Badge tone={a.kind === 'no' ? 'gray' : 'green'}>{a.kind === 'no' ? 'kann nicht' : 'gern'}</Badge> <span className="ml-1">{availabilityText(a)}</span>
              </span>
              <button className="btn-ghost btn-sm" onClick={() => send('DELETE', { id: a.id }, a.id)} disabled={busy !== null} aria-label={`${availabilityText(a)} entfernen`}>
                {busy === a.id ? <Spinner /> : <X className="w-4 h-4" />}
              </button>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={add} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Was" htmlFor={id('kind')}>
            <select id={id('kind')} className="input" value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as 'no' | 'yes' })}>
              <option value="no">Kann nicht</option>
              <option value="yes">Arbeite gern</option>
            </select>
          </Field>
          <Field label="Wann" htmlFor={id('mode')}>
            <select id={id('mode')} className="input" value={v.weekly ? 'week' : 'days'} onChange={(e) => setV({ ...v, weekly: e.target.value === 'week' })}>
              <option value="week">Jede Woche</option>
              <option value="days">Bestimmte Tage</option>
            </select>
          </Field>
          {v.weekly ? (
            <div className="col-span-2">
              <Field label="Wochentag" htmlFor={id('weekday')}>
                <select id={id('weekday')} className="input" value={v.weekday} onChange={(e) => setV({ ...v, weekday: Number(e.target.value) })}>
                  {WEEKDAYS_LONG.map((d, i) => (
                    <option key={d} value={i + 1}>
                      {d}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          ) : (
            <>
              <Field label="Von" htmlFor={id('from')}>
                <input id={id('from')} type="date" className="input" value={v.from} min={today} required onChange={(e) => setV({ ...v, from: e.target.value, to: e.target.value > v.to ? e.target.value : v.to })} />
              </Field>
              <Field label="Bis" htmlFor={id('to')}>
                <input id={id('to')} type="date" className="input" value={v.to} min={v.from} required onChange={(e) => setV({ ...v, to: e.target.value })} />
              </Field>
            </>
          )}
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={v.allDay} onChange={(e) => setV({ ...v, allDay: e.target.checked })} /> Den ganzen Tag
        </label>
        {!v.allDay && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Ab" htmlFor={id('start')} hint="leer: ab Tagesbeginn">
              <input id={id('start')} type="time" className="input" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} required={!v.end} />
            </Field>
            <Field label="Bis" htmlFor={id('end')} hint="leer: bis Tagesende">
              <input id={id('end')} type="time" className="input" value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} required={!v.start} />
            </Field>
          </div>
        )}
        {msg && (
          <p role="status" className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
            {msg.text}
          </p>
        )}
        <button className="btn-primary w-full sm:w-auto" disabled={busy !== null}>
          {busy === 'add' ? <Spinner /> : 'Eintragen'}
        </button>
      </form>
    </div>
  );
}
