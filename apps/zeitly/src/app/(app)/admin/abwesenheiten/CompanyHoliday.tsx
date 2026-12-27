'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarOff, Undo2 } from 'lucide-react';
import { Sheet } from '@/components/Sheet';
import { Card, Field, Spinner } from '@/components/ui';
import { fmtDays, fmtNumber, fmtRange } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { CompanyHoliday as Entered, HolidayPerson } from '@/lib/company-holiday';
import { useAfterTrial } from '@/components/after-trial';

type Answer = { people?: HolidayPerson[]; count?: number; skipped?: string[]; left?: string[]; error?: string };
async function call(method: 'GET' | 'POST' | 'DELETE', body: Record<string, unknown>, signal?: AbortSignal): Promise<Answer> {
  const url = '/api/admin/company-holiday';
  const r = await (method === 'GET' ? fetch(`${url}?${new URLSearchParams(body as Record<string, string>)}`, { signal }) : fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung.' };
}
const people = (n: number) => (n === 1 ? '1 Person' : `${n} Personen`);

/** One period entered as vacation for the whole company or a department, and taken back as a whole. */
export function CompanyHoliday({ entered, departments, department }: { entered: Entered[]; departments: Array<{ id: string; name: string }>; department?: string }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [open, setOpen] = useState<'new' | Entered | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const done = (text: string, close: boolean, month?: string) => {
    if (close) setOpen(null);
    setMessage({ ok: true, text });
    if (month) router.push(`/admin/abwesenheiten?m=${month}${department ? `&abt=${department}` : ''}`);
    router.refresh();
  };
  const failed = (text: string) => setMessage({ ok: false, text });

  if (over && !entered.length) return null;
  return (
    <Card title="Betriebsurlaub" className="mb-4">
      <p className="text-sm text-muted mb-3">Einen Zeitraum für alle oder eine Abteilung auf einmal als Urlaub eintragen. Du siehst vorher, wie viele Tage es jede Person kostet.</p>
      {entered.length > 0 && (
        <ul className="divide-y divide-line text-sm mb-3" data-testid="company-holidays">
          {entered.map((h) => (
            <li key={h.id} className="py-2 flex items-center justify-between gap-3">
              <span>
                <span className="font-medium">{fmtRange(h.from, h.to)}</span> <span className="text-muted">{people(h.people)}</span>
              </span>
              {!over && (
                <button className="btn-ghost btn-sm" aria-label={`Betriebsurlaub ${fmtRange(h.from, h.to)} zurücknehmen`} onClick={() => setOpen(h)}>
                  <Undo2 className="w-4 h-4" /> Zurücknehmen
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <p role="status" className={message ? `text-sm mb-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}` : 'sr-only'}>
        {message?.text}
      </p>
      {!over && (
        <button
          className="btn-secondary btn-sm"
          onClick={() => {
            setMessage(null);
            setOpen('new');
          }}
        >
          <CalendarOff className="w-4 h-4" /> Betriebsurlaub eintragen
        </button>
      )}
      {open === 'new' && <EnterSheet departments={departments} onClose={() => setOpen(null)} onDone={done} onFailed={failed} />}
      {open && open !== 'new' && <RemoveSheet holiday={open} onClose={() => setOpen(null)} onDone={done} onFailed={failed} />}
    </Card>
  );
}

interface SheetProps {
  onClose: () => void;
  /** `close` unless the window was closed while it was saving; another one may be open by then. */
  onDone: (text: string, close: boolean, month?: string) => void;
  /** Also seen when the window was closed meanwhile. */
  onFailed: (text: string) => void;
}

function useMounted() {
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  return mounted;
}

/** What stands below a name. */
function about(p: HolidayPerson): string {
  if (p.status === 'own') return 'Deinen eigenen Urlaub beantragst du selbst';
  if (p.status === 'none') return 'Kein Arbeitstag in diesem Zeitraum';
  if (p.status === 'away') return p.requested ? 'Schon beantragt, bitte unter Freigaben entscheiden' : 'Ist an diesen Tagen schon abwesend';
  if (p.status === 'closed') return 'Der Monat ist schon abgeschlossen';
  const left = p.left.map((l) => `${p.left.length > 1 ? `${l.year}: ` : ''}${l.days < 0 ? `${fmtNumber(-l.days)} zu wenig` : `${fmtNumber(l.days)} offen`}`).join(', ');
  return [
    p.unknown ? fmtDays(p.days) : `${fmtDays(p.days)}, danach ${left}`,
    p.unknown ? 'Urlaubsstand noch nicht eingetragen' : p.noStart && 'Übertrag fehlt',
    p.partly && (p.requested ? 'sonst schon beantragt oder abwesend' : 'sonst schon abwesend'),
    p.shifts > 0 && `${p.shifts} geplante ${p.shifts === 1 ? 'Schicht' : 'Schichten'}`,
  ]
    .filter(Boolean)
    .join(' · ');
}

function EnterSheet({ departments, onClose, onDone, onFailed }: SheetProps & { departments: Array<{ id: string; name: string }> }) {
  const [v, setV] = useState({ from: '', to: '', dep: '' });
  const [list, setList] = useState<HolidayPerson[] | null>(null);
  /** Ticked or unticked by hand; otherwise everybody with enough days is in. */
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [agreed, setAgreed] = useState(false);
  const [tell, setTell] = useState(true);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const id = useRef(newId());
  const mounted = useMounted();
  // while a date is being typed its year is 0002
  const ready = v.from > '2000' && v.to > '2000';

  useEffect(() => {
    setList(null);
    setChosen({});
    setError(null);
    setLoading(false);
    if (!ready) return;
    const stop = new AbortController();
    setLoading(true);
    void call('GET', { from: v.from, to: v.to }, stop.signal).then((d) => {
      if (stop.signal.aborted) return;
      setLoading(false);
      if (d.people) setList(d.people);
      else setError(d.error!);
    });
    return () => stop.abort();
  }, [v.from, v.to, ready]);

  const shown = (list ?? []).filter((p) => !v.dep || p.departmentId === v.dep);
  const can = (p: HolidayPerson) => p.status === 'open' || p.status === 'short';
  const isIn = (p: HolidayPerson) => can(p) && (chosen[p.id] ?? p.status === 'open');
  const picked = shown.filter(isIn);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const d = await call('POST', { id: id.current, from: v.from, to: v.to, userIds: picked.map((p) => p.id), shortIds: picked.filter((p) => p.status === 'short').map((p) => p.id), agreed, tell });
    setBusy(false);
    if (d.error) {
      onFailed(`Betriebsurlaub nicht eingetragen: ${d.error}`);
      return setError(d.error);
    }
    onDone(
      [`Betriebsurlaub ${fmtRange(v.from, v.to)} für ${people(d.count!)} eingetragen.`, d.skipped!.length && `Nicht eingetragen, weil sich inzwischen etwas geändert hat: ${d.skipped!.join(', ')}.`].filter(Boolean).join(' '),
      mounted.current,
      v.from.slice(0, 7),
    );
  }
  /** The agreement is about exactly these people and days. */
  const anew = () => {
    id.current = newId();
    setAgreed(false);
  };
  const change = (next: Partial<typeof v>) => {
    anew();
    setV({ ...v, ...next });
  };

  return (
    <Sheet title="Betriebsurlaub eintragen" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Erster Tag" htmlFor="ch-from">
            <input id="ch-from" type="date" className="input" value={v.from} onChange={(e) => change({ from: e.target.value, ...(v.to && v.to < e.target.value && e.target.value > '2000' ? { to: e.target.value } : {}) })} required />
          </Field>
          <Field label="Letzter Tag" htmlFor="ch-to">
            <input id="ch-to" type="date" className="input" value={v.to} min={v.from || undefined} onChange={(e) => change({ to: e.target.value })} required />
          </Field>
        </div>
        {departments.length > 0 && (
          <Field label="Für wen" htmlFor="ch-dep">
            <select id="ch-dep" className="input" value={v.dep} onChange={(e) => change({ dep: e.target.value })}>
              <option value="">Alle</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </Field>
        )}
        <p className={loading ? 'text-sm text-muted flex items-center gap-2' : 'sr-only'} role="status">
          {loading ? (
            <>
              <Spinner /> Urlaubstage werden gerechnet
            </>
          ) : (
            list && `Urlaubstage für ${people(list.length)} gerechnet`
          )}
        </p>
        {list && (
          <fieldset>
            <legend className="label">Personen</legend>
            {shown.length === 0 && <p className="text-sm text-muted">In dieser Auswahl ist niemand.</p>}
            <ul className="divide-y divide-line text-sm max-h-72 overflow-y-auto" data-testid="holiday-people">
              {shown.map((p) => (
                <li key={p.id}>
                  <label className="flex items-start gap-3 py-2">
                    <input
                      type="checkbox"
                      className="mt-0.5 w-5 h-5 shrink-0"
                      checked={isIn(p)}
                      disabled={!can(p) || busy}
                      onChange={(e) => {
                        anew();
                        setChosen({ ...chosen, [p.id]: e.target.checked });
                      }}
                    />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className={can(p) ? 'font-medium' : 'text-muted'}>{p.name}</span>
                      <span className={`block ${p.status === 'short' ? 'text-amber-800' : 'text-muted'}`}>{about(p)}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {shown.some((p) => p.status === 'short') && <p className="text-xs text-muted mt-2">Wer zu wenig Urlaub hat, ist nicht angehakt. Vorgriff auf das nächste Jahr, Zeitausgleich oder unbezahlten Urlaub vereinbarst du mit der Person.</p>}
          </fieldset>
        )}
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} required />
          <span>Der Betriebsurlaub ist mit den angehakten Personen vereinbart, zum Beispiel im Dienstvertrag. Anordnen lässt er sich nicht.</span>
        </label>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0" checked={tell} onChange={(e) => setTell(e.target.checked)} />
          <span>Mitteilung schicken (App und E-Mail). Du siehst dann unter Mitteilungen, wer sie gelesen hat.</span>
        </label>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy || !agreed || !picked.length}>
          {busy ? <Spinner /> : picked.length ? `Für ${people(picked.length)} eintragen` : 'Eintragen'}
        </button>
      </form>
    </Sheet>
  );
}

function RemoveSheet({ holiday, onClose, onDone, onFailed }: SheetProps & { holiday: Entered }) {
  const [tell, setTell] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const notice = useRef(newId());
  const mounted = useMounted();
  async function remove(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const d = await call('DELETE', { id: holiday.id, notice: tell ? notice.current : null });
    setBusy(false);
    if (d.error) {
      onFailed(`Betriebsurlaub nicht zurückgenommen: ${d.error}`);
      return setError(d.error);
    }
    onDone([d.count ? `Betriebsurlaub für ${people(d.count)} zurückgenommen.` : 'Nichts zurückgenommen.', d.left!.length && `Unverändert, weil der Monat schon abgeschlossen ist: ${d.left!.join(', ')}.`].filter(Boolean).join(' '), mounted.current);
  }
  return (
    <Sheet title="Betriebsurlaub zurücknehmen" subtitle={`${fmtRange(holiday.from, holiday.to)}, ${people(holiday.people)}`} onClose={onClose}>
      <form onSubmit={remove} className="space-y-3">
        <p className="text-sm">Die Urlaubstage dieser Eintragung werden bei allen entfernt und stehen wieder im Urlaubskonto. Anderer Urlaub bleibt. Für eine einzelne Person geht das auf ihrer Seite.</p>
        <label className="flex items-start gap-3 text-sm">
          <input type="checkbox" className="mt-0.5 w-5 h-5 shrink-0" checked={tell} onChange={(e) => setTell(e.target.checked)} />
          <span>Mitteilung schicken (App und E-Mail)</span>
        </label>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy}>
          {busy ? <Spinner /> : 'Zurücknehmen'}
        </button>
      </form>
    </Sheet>
  );
}
