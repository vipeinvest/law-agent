'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import type { Rota } from '@/domain/oncall';
import type { PlannedBlock, RotaPreview } from '@/lib/oncall';
import { fmtDate } from '@/lib/format';
import { Sheet } from '@/components/Sheet';
import { Field, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

type Person = { id: string; name: string; /** hears of a change by mail */ mailed: boolean };

async function post<T>(body: object, signal?: AbortSignal): Promise<{ data?: T; error?: string }> {
  const r = await fetch('/api/admin/oncall', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok ? { data: d } : { error: d?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.' };
}
const untold = (names: string[]) => (names.length ? `Gespeichert. Keine E-Mail ging an: ${names.join(', ')}. Bitte selbst Bescheid geben.` : null);

function PlanDutyOpen({ people, from, hours, primary }: { people: Person[]; from: string; hours: { start: string; end: string; friday?: string }; primary: boolean }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  return (
    <div>
      <button className={`${primary ? 'btn-primary' : 'btn-secondary'} btn-sm`} onClick={() => setOpen(true)}>
        + Einteilen
      </button>
      {note && <p className="text-sm text-amber-800 mt-1" role="status">{note}</p>}
      {open && (
        <PlanSheet
          people={people}
          from={from}
          hours={hours}
          onClose={() => setOpen(false)}
          onSaved={(names) => {
            setOpen(false);
            setNote(untold(names));
          }}
        />
      )}
    </div>
  );
}

/** What does not fit is 0, so that the form can say so; "every day" is a choice of its own. */
const everyDays = (s: string) => (/^\d{1,2}$/.test(s.trim()) && Number(s) > 1 ? Number(s) : 0);

function PlanSheet({ people, from, hours, onClose, onSaved }: { people: Person[]; from: string; hours: { start: string; end: string; friday?: string }; onClose: () => void; onSaved: (notTold: string[]) => void }) {
  const router = useRouter();
  const [r, setR] = useState<Rota>({ from, weeks: 4, people: [], ...hours, daysOff: 'whole' });
  const [weeks, setWeeks] = useState('4');
  const [every, setEvery] = useState('5');
  const [seen, setSeen] = useState<(RotaPreview & { of: Rota }) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = r.people.length > 0 && !!r.from && !!r.start && !!r.end && r.weeks >= 1 && r.weeks <= 52 && (r.every === undefined || (r.every >= 1 && r.every <= 60));
  // what is saved is what was shown: the plan is worked out again after every change
  useEffect(() => {
    if (!ready) return;
    const stop = new AbortController();
    const wait = setTimeout(async () => {
      const { data, error: failed } = await post<RotaPreview>({ action: 'preview', ...r }, stop.signal);
      if (stop.signal.aborted) return;
      setError(failed ?? null);
      setSeen(data ? { ...data, of: r } : null);
    }, 300);
    return () => {
      clearTimeout(wait);
      stop.abort();
    };
  }, [r, ready]);
  const shown = ready && seen?.of === r ? seen : null;
  const rhythm = r.every === undefined ? 'week' : r.every === 1 ? 'day' : 'some';
  const turn = (id: string) => r.people.indexOf(id) + 1;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!shown) return;
    setBusy(true);
    const { data, error: failed } = await post<{ notTold: string[] }>({ action: 'save', ...r });
    setBusy(false);
    if (!data) return setError(failed ?? null);
    router.refresh();
    onSaved(data.notTold);
  }
  return (
    <Sheet title="Rufbereitschaft einteilen" onClose={onClose}>
      <form onSubmit={save} noValidate className="space-y-4">
        <fieldset>
          <legend className="label">Wer wechselt sich ab?</legend>
          <ul className="max-h-[30dvh] overflow-auto border border-line rounded-lg divide-y divide-line">
            {people.map((p) => (
              <li key={p.id}>
                <label className="flex items-center gap-3 px-3 py-2.5 text-sm">
                  <input type="checkbox" checked={turn(p.id) > 0} onChange={(e) => setR({ ...r, people: e.target.checked ? [...r.people, p.id] : r.people.filter((x) => x !== p.id) })} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{p.name}</span>
                  {turn(p.id) > 0 && r.people.length > 1 && <span className="text-muted tabular-nums">{turn(p.id)}.</span>}
                </label>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted mt-1">In der Reihenfolge, in der du sie anhakst.</p>
        </fieldset>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Wechsel" htmlFor="d-turn">
            <select id="d-turn" className="input" value={rhythm} onChange={(e) => setR({ ...r, every: e.target.value === 'week' ? undefined : e.target.value === 'day' ? 1 : everyDays(every) })}>
              <option value="week">jede Woche</option>
              <option value="day">jeden Tag</option>
              <option value="some">Dienst nur alle paar Tage</option>
            </select>
          </Field>
          {rhythm === 'some' && (
            <Field label="Alle wie viele Tage?" htmlFor="d-every" hint="5 heißt: jeder fünfte Tag">
              <input
                id="d-every"
                inputMode="numeric"
                className="input"
                value={every}
                onChange={(e) => {
                  setEvery(e.target.value);
                  setR({ ...r, every: everyDays(e.target.value) });
                }}
              />
            </Field>
          )}
        </div>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Erster Tag" htmlFor="d-from">
            <input id="d-from" type="date" className="input" value={r.from} onChange={(e) => setR({ ...r, from: e.target.value })} />
          </Field>
          <Field label="Wochen" htmlFor="d-weeks">
            <input
              id="d-weeks"
              inputMode="numeric"
              className="input"
              value={weeks}
              onChange={(e) => {
                setWeeks(e.target.value);
                setR({ ...r, weeks: /^\d{1,2}$/.test(e.target.value.trim()) ? Number(e.target.value) : 0 });
              }}
            />
          </Field>
          <Field label="Werktags von" htmlFor="d-start">
            <input id="d-start" type="time" className="input" value={r.start} onChange={(e) => setR({ ...r, start: e.target.value })} />
          </Field>
          <Field label="bis" htmlFor="d-end" hint={r.start && r.end && r.end <= r.start ? 'am nächsten Tag' : undefined}>
            <input id="d-end" type="time" className="input" value={r.end} onChange={(e) => setR({ ...r, end: e.target.value })} />
          </Field>
        </div>
        <Field label="Freitags schon ab (optional)" htmlFor="d-friday" hint="Wenn freitags früher Schluss ist">
          <input id="d-friday" type="time" className="input max-w-[50%]" value={r.friday ?? ''} onChange={(e) => setR({ ...r, friday: e.target.value || undefined })} />
        </Field>
        <Field label="Samstag, Sonntag und Feiertag" htmlFor="d-off">
          <select id="d-off" className="input" value={r.daysOff} onChange={(e) => setR({ ...r, daysOff: e.target.value as Rota['daysOff'] })}>
            <option value="whole">rund um die Uhr</option>
            <option value="same">gleiche Zeiten wie werktags</option>
            <option value="none">keine Rufbereitschaft</option>
          </select>
        </Field>
        {!ready && <p className="text-sm text-muted">{r.weeks < 1 || r.weeks > 52 ? 'Bitte 1 bis 52 Wochen angeben.' : !r.people.length ? 'Hak an, wer an die Reihe kommt. Dann siehst du hier den Plan.' : r.every !== undefined && (r.every < 1 || r.every > 60) ? 'Bitte 2 bis 60 Tage angeben.' : 'Bitte den ersten Tag und beide Zeiten angeben.'}</p>}
        {shown && (
          <>
            <ul className="text-sm max-h-[30dvh] overflow-auto divide-y divide-line border border-line rounded-lg" data-testid="rota-preview">
              {shown.blocks.map((b, i) => (
                <li key={i} className="flex flex-wrap justify-between gap-x-3 px-3 py-2">
                  <span className="font-medium [overflow-wrap:anywhere]">{b.name}</span>
                  <span className="tabular-nums">{b.text}</span>
                </li>
              ))}
              {!shown.blocks.length && <li className="px-3 py-2 text-muted">An diesen Tagen ist niemand in Rufbereitschaft.</li>}
            </ul>
            {shown.hints.length > 0 && (
              <ul className="text-sm bg-amber-50 text-amber-900 rounded-lg p-3 space-y-1" data-testid="rota-hints">
                {shown.hints.map((h) => (
                  <li key={h}>{h}</li>
                ))}
              </ul>
            )}
          </>
        )}
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy || !shown?.blocks.length}>
          {busy ? <Spinner /> : 'Einteilen und verständigen'}
        </button>
      </form>
    </Sheet>
  );
}

function ChangeDutyOpen({ block, people }: { block: PlannedBlock; people: Person[] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [dates, setDates] = useState<string[]>([]);
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const ahead = block.days.slice(block.past).map((d) => d.date);
  // nobody is written to about days that are over
  const tells = dates.some((d) => ahead.includes(d));

  function done() {
    setOpen(false);
    setNote(null);
    router.refresh();
  }
  async function send(next: string | null) {
    setBusy(true);
    const { data, error: failed } = await post<{ notTold: string[] }>({ action: 'change', userId: block.userId, dates, to: next });
    setBusy(false);
    setError(failed ?? null);
    if (!data) return;
    // the row may be another one afterwards, so this is said before the list changes
    if (data.notTold.length) return setNote(untold(data.notTold));
    setOpen(false);
    router.refresh();
  }
  return (
    <div className="shrink-0 text-right">
      <button
        className="btn-ghost btn-sm"
        aria-label={`Rufbereitschaft von ${block.name} ändern, ${block.text}`}
        onClick={() => {
          // whoever is away gives up those days first of all; what is over stays with whoever did it
          setDates(block.missing.some((d) => ahead.includes(d)) ? block.missing.filter((d) => ahead.includes(d)) : ahead);
          setTo('');
          setError(null);
          setOpen(true);
        }}
      >
        Ändern
      </button>
      {open && note && (
        <Sheet title={`Rufbereitschaft: ${block.name}`} onClose={done}>
          <div className="space-y-4">
            <p className="text-sm" role="status">
              {note}
            </p>
            <button className="btn-primary" onClick={done}>
              Alles klar
            </button>
          </div>
        </Sheet>
      )}
      {open && !note && (
        <Sheet title={`Rufbereitschaft: ${block.name}`} onClose={() => setOpen(false)}>
          <div className="space-y-4">
            <fieldset>
              <legend className="label">Welche Tage?</legend>
              <ul className="max-h-[40dvh] overflow-auto border border-line rounded-lg divide-y divide-line">
                {block.days.map((d) => (
                  <li key={d.date}>
                    <label className="flex items-center gap-3 px-3 py-2.5 text-sm">
                      <input type="checkbox" checked={dates.includes(d.date)} onChange={(e) => setDates(e.target.checked ? [...dates, d.date] : dates.filter((x) => x !== d.date))} />
                      <span className="flex-1">{fmtDate(d.date, { weekday: true, year: false })}</span>
                      <span className="tabular-nums text-muted">{d.start === d.end ? `24 Stunden ab ${d.start}` : `${d.start}–${d.end}`}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </fieldset>
            <Field label="Wer übernimmt?" htmlFor="d-to">
              <select id="d-to" className="input" value={to} onChange={(e) => setTo(e.target.value)}>
                <option value="">Bitte wählen</option>
                {people.filter((p) => p.id !== block.userId).map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </Field>
            {error && (
              <p className="text-sm text-red-700" role="alert">
                {error}
              </p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <button className="btn-primary" disabled={busy || !to || !dates.length} onClick={() => send(to)}>
                {busy ? <Spinner /> : tells && (block.mailed || people.find((p) => p.id === to)?.mailed) ? 'Übergeben und verständigen' : 'Übergeben'}
              </button>
              <button className="btn-ghost btn-sm text-red-700" disabled={busy || !dates.length} onClick={() => confirm(`${dates.length === 1 ? 'Diesen Tag' : `Diese ${dates.length} Tage`} aus dem Plan nehmen?${tells && block.mailed ? ` ${block.name} bekommt eine E-Mail.` : ''}`) && send(null)}>
                Aus dem Plan nehmen
              </button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}

/** Enters the days that are over for somebody who does not use the app. */
function BookForOpen({ userId, name, dates }: { userId: string; name: string; dates: string[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    setBusy(true);
    const { error: failed } = await post({ action: 'book', userId, dates });
    setBusy(false);
    setError(failed ?? null);
    if (!failed) router.refresh();
  }
  const days = dates.length === 1 ? '1 Tag' : `${dates.length} Tage`;
  return (
    <div className="mt-1">
      <button className="btn-secondary btn-sm" disabled={busy} aria-label={`${days} für ${name} eintragen`} onClick={() => confirm(`${days} Rufbereitschaft in die Zeiten von ${name} eintragen? ${dates.map((d) => fmtDate(d, { weekday: true, year: false })).join(', ')}`) && run()}>
        {busy ? <Spinner /> : `${days} eintragen`}
      </button>
      {error && (
        <p className="text-sm text-red-700 mt-1" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export const PlanDuty = whileOpen(PlanDutyOpen);
export const ChangeDuty = whileOpen(ChangeDutyOpen);
export const BookFor = whileOpen(BookForOpen);
