'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarPlus, X } from 'lucide-react';
import { DurationInput, durationToBook } from '@/components/HourInputs';
import { PlaceSelect } from '@/components/places';
import { Sheet } from '@/components/Sheet';
import { Badge, Field, Spinner } from '@/components/ui';
import type { EntryLocation } from '@/domain/types';
import { tk, type Translate } from '@/i18n/core';
import { useT } from '@/i18n/client';
import type { LastTime } from '@/lib/fill-days';
import { fmtDate, fmtH } from '@/lib/format';
import { formatMinutes } from '@/domain/time';

interface Row {
  start: string;
  end: string;
  pause: string;
  duration: string;
}
const EMPTY: Row = { start: '', end: '', pause: '', duration: '' };
const isEmpty = (r: Row) => !r.start && !r.end && !r.duration.trim();
const rowOf = (l: LastTime): Row => ({ start: l.start ?? '', end: l.end ?? '', pause: l.breakMinutes ? String(l.breakMinutes) : '', duration: l.durationMinutes ? formatMinutes(l.durationMinutes) : '' });
const minuteOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
/** By the clock on the wall; an end before the start is on the next day. */
const netMinutes = (r: Row) => ((minuteOf(r.end) - minuteOf(r.start) + 1440) % 1440 || 1440) - (Number(r.pause) || 0);

export interface FillDaysProps {
  /** Days that have nothing yet. */
  days: string[];
  /** Days without a roster: nobody knows which of them were worked, so they are never filled all at once. */
  unsure?: string[];
  /** Those of them that a holiday or an absence covers in part: they are not like the others. */
  half: string[];
  last: Record<string, LastTime>;
  projects: Array<{ id: string; code: string; name: string }>;
  recordMode: 'full' | 'duration_only';
  place: EntryLocation;
  userId?: string;
  /** Open right away: somebody came here to enter them. */
  start?: boolean;
}

/** Books the open days in one go: one line per day, a line left empty stays open. */
export function FillDays({ start, ...props }: FillDaysProps) {
  const t = useT();
  const [open, setOpen] = useState(!!start);
  useEffect(() => {
    if (!start) return;
    // once is enough: not again after a reload or when a booking is deleted. Next takes over the new address only
    // after its own effects have run, and only without a state of its own; navigating instead would close the sheet.
    const id = setTimeout(() => {
      const url = new URL(window.location.href);
      url.searchParams.delete('eintragen');
      window.history.replaceState(null, '', url);
    });
    return () => clearTimeout(id);
  }, [start]);
  if (props.days.length + (props.unsure?.length ?? 0) < 2) return null;
  return (
    <>
      <button type="button" className="btn-secondary btn-sm" onClick={() => setOpen(true)}>
        <CalendarPlus className="w-4 h-4" /> {t('Mehrere Tage eintragen')}
      </button>
      {open && <FillSheet {...props} onClose={() => setOpen(false)} />}
    </>
  );
}

function FillSheet({ days, unsure = [], half, last, projects, recordMode, place, userId, onClose }: Omit<FillDaysProps, 'start'> & { onClose: () => void }) {
  const t = useT();
  const router = useRouter();
  const duration = recordMode === 'duration_only';
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [same, setSame] = useState<Row>(EMPTY);
  const [location, setLocation] = useState(place);
  const [projectId, setProjectId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = (d: string) => fmtDate(d, { weekday: true, year: false }, t);
  const row = (d: string) => rows[d] ?? EMPTY;
  const filled = [...days, ...unsure].filter((d) => !isEmpty(row(d)));
  const whole = days.filter((d) => !half.includes(d));
  const known = whole.filter((d) => last[d] && (duration ? last[d].durationMinutes : last[d].start));
  const set = (d: string, change: Partial<Row>) => setRows((all) => ({ ...all, [d]: { ...(all[d] ?? EMPTY), ...change } }));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    // a time typed in half reads as empty
    const broken = Array.from((e.currentTarget as HTMLFormElement).querySelectorAll<HTMLInputElement>('[data-day] input')).find((x) => x.validity.badInput);
    if (broken) {
      broken.focus();
      return setError(`${name(broken.closest<HTMLElement>('[data-day]')!.dataset.day!)}: ${broken.type === 'time' ? t('Beginn oder Ende fehlt.') : t('Bitte die Pause prüfen.')}`);
    }
    const list = [];
    for (const d of filled) {
      const read = readRow(row(d), duration, t);
      if ('error' in read) {
        // the line may be far above the message
        const fields = inputsOf(d);
        (fields.find((x) => !x.value && x.type === 'time') ?? fields[fields.length - 1])?.focus();
        return setError(`${name(d)}: ${read.error}`);
      }
      list.push({ date: d, ...read });
    }
    setBusy(true);
    const res = await fetch('/api/entries/days', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ days: list, location, projectId: projectId || null, ...(userId ? { userId } : {}) }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError(t('Nicht gespeichert: Keine Verbindung.'));
    if (!res.ok) return setError(t.msg((await res.json().catch(() => ({}))).error || tk('Speichern fehlgeschlagen.')));
    router.refresh();
    onClose();
  }

  return (
    <Sheet title={t('Mehrere Tage eintragen')} subtitle={t('Bitte so, wie wirklich gearbeitet wurde. Leere Tage bleiben offen.')} onClose={onClose}>
      <form onSubmit={submit} className="space-y-3 text-sm" noValidate>
        <fieldset className="rounded-lg bg-gray-50 border border-line p-3">
          <legend className="sr-only">{t('Für alle Tage gleich')}</legend>
          <div className="font-medium mb-2" aria-hidden>
            {t('Für alle Tage gleich')}
          </div>
          <Times id="same" label={t('alle Tage')} value={same} duration={duration} onChange={(change) => setSame({ ...same, ...change })} headed />
          <div className="mt-2 flex flex-wrap gap-2">
            {whole.length > 0 && (
              <button type="button" className="btn-secondary btn-sm" disabled={isEmpty(same)} onClick={() => setRows((all) => ({ ...all, ...Object.fromEntries(whole.map((d) => [d, same])) }))}>
                {t('In alle Tage übernehmen')}
              </button>
            )}
            {known.length > 0 && (
              <button type="button" className="btn-ghost btn-sm" onClick={() => setRows((all) => ({ ...all, ...Object.fromEntries(known.map((d) => [d, rowOf(last[d])])) }))}>
                {t('Wie zuletzt am selben Wochentag')}
              </button>
            )}
          </div>
        </fieldset>
        {[days, unsure].map((list, i) => list.length > 0 && (
        <ul key={i} className="divide-y divide-line">
          {i === 1 && <li className="py-2 text-muted">{t('Tage ohne Dienstplan: Bitte nur eintragen, was gearbeitet wurde.')}</li>}
          {list.map((d) => (
            <li key={d} data-day={d} className="py-2" data-testid="fill-row">
              <div className="flex items-center justify-between gap-2 min-h-8">
                <span className="font-medium flex items-center gap-2">
                  {name(d)}
                  {half.includes(d) && <Badge tone="blue">{t('halber Tag')}</Badge>}
                </span>
                <span className="flex items-center gap-1 text-muted tabular-nums">
                  {i === 1 && isEmpty(row(d)) && !isEmpty(same) && (
                    <button type="button" className="btn-ghost btn-sm" aria-label={t('{day}: Zeit von oben', { day: name(d) })} onClick={() => set(d, same)}>
                      {t('Zeit von oben')}
                    </button>
                  )}
                  {!duration && row(d).start && row(d).end && fmtH(netMinutes(row(d)))}
                  {!isEmpty(row(d)) && (
                    <button type="button" className="btn-ghost btn-sm" aria-label={t('{day} leeren', { day: name(d) })} onClick={() => {
                        setRows((all) => ({ ...all, [d]: EMPTY }));
                        inputsOf(d)[0]?.focus(); // this button goes away
                      }}>
                      <X className="w-4 h-4" />
                    </button>
                  )}
                </span>
              </div>
              <Times id={d} label={name(d)} value={row(d)} duration={duration} onChange={(change) => set(d, change)} />
            </li>
          ))}
        </ul>
        ))}
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('Ort')} htmlFor="fill-place">
            <PlaceSelect id="fill-place" value={location} onChange={setLocation} />
          </Field>
          <Field label={t('Projekt / Kostenstelle')} htmlFor="fill-project">
            <select id="fill-project" className="input" value={projectId} onChange={(e) => setProjectId(e.target.value)}>
              <option value="">{t('Kein Projekt')}</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code} – {p.name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button className="btn-primary w-full" disabled={busy || !filled.length}>
          {busy ? <Spinner /> : filled.length === 1 ? t('1 Tag eintragen') : t('{n} Tage eintragen', { n: filled.length })}
        </button>
      </form>
    </Sheet>
  );
}

const inputsOf = (d: string) => Array.from(document.querySelectorAll<HTMLInputElement>(`[data-day="${d}"] input`));

function readRow(r: Row, duration: boolean, t: Translate): { start: string | null; end: string | null; breakMinutes: number; durationMinutes: number | null } | { error: string } {
  if (duration) {
    const d = durationToBook(r.duration, t);
    return 'error' in d ? d : { start: null, end: null, breakMinutes: 0, durationMinutes: d.minutes };
  }
  if (!r.start || !r.end) return { error: t('Beginn oder Ende fehlt.') };
  const breakMinutes = Number(r.pause || 0);
  if (!Number.isInteger(breakMinutes) || breakMinutes < 0 || breakMinutes > 600 || netMinutes(r) <= 0) return { error: t('Bitte die Pause prüfen.') };
  return { start: r.start, end: r.end, breakMinutes, durationMinutes: null };
}

/** The fields of one line. `headed` shows what they are; the lines below only tell it to screen readers. */
function Times({ id, label, value, duration, onChange, headed }: { id: string; label: string; value: Row; duration: boolean; onChange: (change: Partial<Row>) => void; headed?: boolean }) {
  const t = useT();
  if (duration) return <DurationInput id={`fill-${id}`} value={value.duration} onChange={(text) => onChange({ duration: text })} label={`${t('Dauer')}, ${label}`} />;
  const field = (key: 'start' | 'end' | 'pause', title: string) => (
    <label className="block min-w-0">
      {headed && (
        <span className="text-xs text-muted" aria-hidden>
          {title}
        </span>
      )}
      <input className="input !px-2" aria-label={`${title}, ${label}`} value={value[key]} onChange={(e) => onChange({ [key]: e.target.value })} {...(key === 'pause' ? { type: 'number', min: 0, max: 600, step: 5, inputMode: 'numeric' as const, placeholder: '0' } : { type: 'time' })} />
    </label>
  );
  return (
    <div className="grid grid-cols-[1fr_1fr_5rem] gap-2">
      {field('start', t('Beginn'))}
      {field('end', t('Ende'))}
      {field('pause', t('Pause (min)'))}
    </div>
  );
}
