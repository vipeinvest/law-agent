'use client';
import { useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { HoursInput } from '@/components/HourInputs';
import { Sheet } from '@/components/Sheet';
import { Badge, Field, Spinner } from '@/components/ui';
import { allowancesIn, costsMore, describeAllowance, MAX_ALLOWANCES, NIGHT_SUPPLEMENT, TRADES, withAllowance, type Allowance } from '@/domain/allowances';
import { formatHoursInput, parseHours } from '@/domain/hours';
import { fmtAmount, parseAmount } from '@/domain/pay-items';
import { placeLabel } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';
import { fmtDate, fmtMonth } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { Suggestion } from '@/lib/allowances';

export interface AllowanceProps {
  year: number;
  month: number;
  rules: Allowance[];
  suggestions: Suggestion[];
  /** Days that bring no day allowance because only their length was entered. */
  untimed: Array<{ name: string; days: number }>;
  places: EntryLocation[];
  departments: Array<{ id: string; name: string }>;
}

async function send(method: 'POST' | 'PATCH', body: object): Promise<{ count?: number; rules?: Allowance[]; error?: string }> {
  const r = await fetch('/api/admin/pay-items', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung.' };
}
const keyOf = (x: Suggestion) => `${x.rule} ${x.userId}`;

/** What the records of the month say about allowances and is not entered yet. */
export function TakeAllowances({ year, month, rules, suggestions, untimed, loading, refresh, onSaved }: AllowanceProps & { /** Newer numbers are on their way. */ loading: boolean; refresh: () => void; onSaved: (text: string) => void }) {
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const note = untimed.length > 0 && (
    <p className="bg-amber-50 text-amber-900 rounded-lg p-3 mb-3 text-sm" data-testid="allowance-untimed">
      Ohne Beginn und Ende zählt das Taggeld nicht: {untimed.map((u) => `${u.name} (${u.days === 1 ? '1 Tag' : `${u.days} Tage`})`).join(', ')}. Trag die Zeiten nach, wenn es zusteht.
    </p>
  );
  if (!suggestions.length && !open) return note || null;
  const names = allowancesIn(rules, monthOf(year, month));
  const chosen = suggestions.filter((x) => picked.has(keyOf(x)));

  function toggle(keys: string[], on: boolean) {
    const next = new Set(picked);
    for (const k of keys) if (on) next.add(k);
    else next.delete(k);
    setPicked(next);
  }
  async function save() {
    setBusy(true);
    setError(null);
    const d = await send('POST', { action: 'take', year, month, picks: chosen.map(({ rule, userId, qty }) => ({ rule, userId, qty })) });
    setBusy(false);
    if (d.error) {
      setError(d.error);
      return refresh();
    }
    setOpen(false);
    onSaved(`${d.count} ${d.count === 1 ? 'Eintrag' : 'Einträge'} aus den Zeiten übernommen.`);
  }
  return (
    <>
    {note}
    <div className="bg-brand/5 rounded-lg p-3 mb-3 text-sm" data-testid="allowance-hint">
      <p>
        {suggestions.some((x) => x.qty < 0)
          ? `Bei ${suggestions.length === 1 ? '1 Zulage' : `${suggestions.length} Zulagen`} stimmt das Eingetragene nicht mit den Zeiten überein.`
          : `Aus den Zeiten: ${suggestions.length === 1 ? '1 Zulage ist' : `${suggestions.length} Zulagen sind`} noch nicht eingetragen.`}{' '}
        <button
          className="underline font-medium disabled:opacity-50"
          disabled={loading}
          onClick={() => {
            setPicked(new Set(suggestions.filter((x) => x.sure).map(keyOf)));
            setError(null);
            setOpen(true);
          }}
        >
          Ansehen und übernehmen
        </button>
      </p>
      {open && (
        <Sheet title={`Zulagen aus den Zeiten, ${fmtMonth(year, month)}`} onClose={() => setOpen(false)}>
          <div className="space-y-4" data-testid="allowance-list">
            {names
              .map((r) => ({ r, list: suggestions.filter((x) => x.rule === r.id) }))
              .filter(({ list }) => list.length)
              .map(({ r, list }) => (
                <fieldset key={r.id}>
                  <legend className="sr-only">{r.label}</legend>
                  <label className="flex items-center gap-3 font-semibold text-sm">
                    <input type="checkbox" checked={list.every((x) => picked.has(keyOf(x)))} onChange={(e) => toggle(list.map(keyOf), e.target.checked)} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">{r.label}</span>
                  </label>
                  <ul className="border border-line rounded-lg divide-y divide-line mt-2">
                    {list.map((x) => (
                      <li key={x.userId}>
                        <label className="flex items-start gap-3 px-3 py-2.5 text-sm">
                          <input type="checkbox" className="mt-0.5" checked={picked.has(keyOf(x))} onChange={(e) => toggle([keyOf(x)], e.target.checked)} />
                          <span className="flex-1 min-w-0">
                            <span className="[overflow-wrap:anywhere]">{x.name}</span>
                            <span className="block text-muted">
                              {x.days} {r.kind === 'hospitality' ? (x.days === 1 ? 'Nacht' : 'Nächte') : x.days === 1 ? 'Tag' : 'Tage'}
                              {x.there && `, eingetragen sind schon ${x.there}`}
                            </span>
                            {x.open && <Badge tone="amber">Monat nicht freigegeben</Badge>}
                            {x.moved && <Badge tone="amber">Abteilung geändert am {fmtDate(x.moved)}</Badge>}
                          </span>
                          <span className="tabular-nums shrink-0">{fmtAmount(x.qty, x.unit)}</span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </fieldset>
              ))}
            {error && (
              <p className="text-sm text-red-700" role="alert">
                {error}
              </p>
            )}
            {suggestions.length ? (
              <button className="btn-primary" disabled={busy || loading || !chosen.length} onClick={save}>
                {busy ? <Spinner /> : chosen.length ? `${chosen.length} übernehmen` : 'Übernehmen'}
              </button>
            ) : (
              <p className="text-sm">Inzwischen ist alles eingetragen.</p>
            )}
          </div>
        </Sheet>
      )}
    </div>
    </>
  );
}

const monthOf = (year: number, month: number) => `${year}-${String(month).padStart(2, '0')}`;
const monthText = (m: string) => fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5)));
const EMPTY = { id: '', from: '', label: '', code: '', what: '', min: '', max: '', gap: '1,5', start: '', end: '', mostly: false, days: 'all' as Allowance['days'], unit: 'st' as Allowance['unit'] | typeof TWELFTHS, amount: '', percent: '', departmentId: '' };
/** Chosen as what is reported: euros, a twelfth of them for every hour begun. */
const TWELFTHS = 'twelfths';
const draftOf = (r: Allowance, month: string): typeof EMPTY => ({ id: r.id, from: r.from > month ? r.from : month, label: r.label, code: r.code, what: r.kind === 'place' ? `place:${r.place}` : r.kind, min: r.minMinutes > 1 ? formatHoursInput(r.minMinutes) : '', max: r.maxMinutes ? formatHoursInput(r.maxMinutes) : '', gap: formatHoursInput(r.gapMinutes ?? 90), start: r.window?.start ?? '', end: r.window?.end ?? '', mostly: !!r.mostly, days: r.days, unit: r.twelfths ? TWELFTHS : r.unit, amount: r.amount === null ? '' : String(r.amount).replace('.', ','), percent: r.percent ? String(r.percent).replace('.', ',') : '', departmentId: r.departmentId ?? '' });

/** Being away is counted by place, or for all work. */
const maybeAway = (what: string) => what === 'work' || what.startsWith('place:');
/** What was filled in for one kind does not stay for another. */
function withKind(v: typeof EMPTY, what: string): typeof EMPTY {
  const next = { ...v, what };
  if (v.what === 'hospitality') Object.assign(next, { unit: 'st', amount: '', label: v.label === NIGHT_SUPPLEMENT ? '' : v.label });
  if (v.what === 'hours') Object.assign(next, { start: '', end: '', mostly: false, unit: v.unit === 'h' ? 'st' : v.unit });
  if (what === 'hospitality') Object.assign(next, { min: '', days: 'all', unit: 'eur', amount: '', label: next.label || NIGHT_SUPPLEMENT });
  if (what === 'hours') next.unit = 'h';
  if (what === 'split' && next.unit === 'h') next.unit = 'st';
  if (next.unit === TWELFTHS && !maybeAway(what)) Object.assign(next, { unit: 'eur' });
  return next;
}

/** Which allowances the company pays for which days. */
export function AllowanceRules({ year, month, rules: known, places, departments, refresh, onClose }: Omit<AllowanceProps, 'suggestions' | 'untimed'> & { refresh: () => void; onClose: () => void }) {
  const shown = monthOf(year, month);
  const added = { ...EMPTY, from: shown };
  const [rules, setRules] = useState(known);
  const [v, setV] = useState<typeof EMPTY | null>(known.length ? null : added);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hotel = v?.what === 'hospitality';
  const latest = allowancesIn(rules);
  const used = latest.flatMap((r) => (r.place && !places.includes(r.place) ? [r.place] : []));

  // a year back for what was forgotten, and a few months ahead
  const months = [...new Set([...Array.from({ length: 16 }, (_, i) => new Date(Date.UTC(year, month - 13 + i, 1)).toISOString().slice(0, 7)), ...(v ? [v.from] : [])])].sort();

  async function store(next: Allowance[]) {
    setBusy(true);
    setError(null);
    const d = await send('PATCH', { known: rules, rules: next });
    setBusy(false);
    if (d.error) return setError(d.error);
    setRules(d.rules ?? next);
    setV(null);
    refresh();
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    if (!v) return;
    const min = v.min.trim() ? parseHours(v.min) : 0;
    if (min === null || min > 1440) return setError('Bitte bei „Ab wie vielen Stunden“ höchstens 24 Stunden angeben, z. B. 3 oder 4:30.');
    const twelfths = v.unit === TWELFTHS;
    const unit = v.unit === TWELFTHS ? 'eur' : v.unit;
    const max = v.max.trim() && v.what !== 'hospitality' && !twelfths ? parseHours(v.max) : undefined;
    if (max !== undefined && (!max || max > 1440 || max < min)) return setError('Bitte bei „Bis höchstens“ gleich viele oder mehr Stunden angeben als bei „Ab wie vielen Stunden“, z. B. 9.');
    const gap = v.what === 'split' ? parseHours(v.gap) : undefined;
    if (gap !== undefined && (!gap || gap < 30 || gap > 720)) return setError('Bitte bei der Pause zwischen den Teilen 0:30 bis 12 Stunden angeben, z. B. 1,5.');
    const amount = unit === 'eur' ? parseAmount(v.amount) : null;
    if (unit === 'eur' && (amount === null || amount <= 0 || amount > 10_000)) return setError('Bitte den Betrag angeben, z. B. 12,50.');
    if (v.what === 'hours' && v.start === v.end) return setError('Bitte zwei verschiedene Uhrzeiten angeben.');
    const percent = costsMore({ kind: v.what, unit }) && v.percent.trim() ? parseAmount(v.percent) : undefined;
    if (percent !== undefined && (percent === null || percent <= 0 || percent > 500)) return setError('Bitte den Zuschlag in Prozent angeben, z. B. 50.');
    const place = v.what.startsWith('place:') ? (v.what.slice(6) as EntryLocation) : null;
    const rule: Allowance = { id: v.id || newId(), from: v.from, label: v.label.trim(), code: v.code.trim(), window: v.what === 'hours' ? { start: v.start, end: v.end } : null, ...(v.what === 'hours' && v.mostly && { mostly: true as const }), kind: place ? 'place' : (v.what as Allowance['kind']), place, minMinutes: min, ...(max && { maxMinutes: max }), ...(gap && { gapMinutes: gap }), days: v.days, unit, amount, ...(twelfths && { twelfths }), departmentId: v.departmentId || null, ...(percent && { percent }) };
    void store(withAllowance(rules, rule));
  }

  return (
    <Sheet title="Zulagen aus den Zeiten" onClose={onClose}>
      <div className="space-y-4">
        <p className="text-sm text-muted">Fairhours zählt jeden Monat mit und schlägt vor, was einzutragen ist. Welche Zulagen zustehen, steht im Kollektivvertrag oder im Dienstvertrag. Freie Verträge zählen nicht mit: Was dort vereinbart ist, trägst du unter „Zulagen und Prämien“ selbst ein.</p>
        {latest.length > 0 && (
          <ul className="border border-line rounded-lg divide-y divide-line text-sm" data-testid="allowance-rules">
            {latest.map((r) => (
              <li key={r.id} className="flex items-start gap-2 px-3 py-2">
                <button className="flex-1 min-w-0 text-left" aria-label={`${r.label} ändern`} disabled={busy} onClick={() => { setError(null); setV(draftOf(r, shown)); }}>
                  <span className="font-medium underline [overflow-wrap:anywhere]">{r.label}</span>
                  <span className="block text-muted [overflow-wrap:anywhere]">{describeAllowance(r, departments.find((d) => d.id === r.departmentId)?.name)}, ab {monthText(r.from)}</span>
                </button>
                <button className="btn-ghost btn-sm shrink-0" aria-label={`${r.label} löschen`} disabled={busy} onClick={() => confirm(`${r.label} nicht mehr vorschlagen? Was schon eingetragen ist, bleibt.`) && void store(rules.filter((x) => x.id !== r.id))}>
                  <X className="w-4 h-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        {!v && latest.length < MAX_ALLOWANCES && (
          <button className="btn-secondary btn-sm" onClick={() => { setError(null); setV(added); }}>
            <Plus className="w-4 h-4" /> Weitere Zulage
          </button>
        )}
        {v && !v.id && !v.label && (
          <div className="text-sm" data-testid="allowance-trades">
            <p className="mb-2">Vorlage für deine Branche:</p>
            <div className="flex flex-wrap gap-2">
              {Object.entries(TRADES).map(([trade, list]) => (
                <button key={trade} type="button" className="btn-ghost btn-sm border border-line" disabled={busy || latest.length + list.length > MAX_ALLOWANCES} onClick={() => void store([...rules, ...list.map((r) => ({ ...r, id: newId(), from: v.from }))])}>
                  {trade}
                </button>
              ))}
              <button type="button" className="btn-ghost btn-sm border border-line" onClick={() => setV(withKind(v, 'hospitality'))}>
                Gastgewerbe
              </button>
              <button type="button" className="btn-ghost btn-sm border border-line" onClick={() => setV({ ...EMPTY, from: v.from, label: 'Taggeld', what: 'place:field', min: '3:01', unit: TWELFTHS })}>
                Transport
              </button>
            </div>
            <p className="text-xs text-muted mt-2">Vergleiche die Uhrzeiten mit deinem Kollektivvertrag und trag danach die Nummern der Lohnarten ein.</p>
          </div>
        )}
        {v && (
          <form onSubmit={submit} className="space-y-3" key={v.id}>
            <Field label="Name der Zulage" htmlFor="al-label">
              <input id="al-label" className="input" value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} maxLength={80} required placeholder="z. B. Außendienst" autoComplete="off" />
            </Field>
            <Field label="Für jeden Tag mit" htmlFor="al-what">
              <select id="al-what" className="input" value={v.what} onChange={(e) => setV(withKind(v, e.target.value))} required>
                <option value="">Bitte wählen</option>
                {[...new Set([...places, ...used])].map((l) => (
                  <option key={l} value={`place:${l}`}>
                    Arbeit am Ort: {placeLabel(l)}
                  </option>
                ))}
                <option value="oncall">Rufbereitschaft</option>
                <option value="night">Nachtarbeit</option>
                <option value="work">Arbeit</option>
                <option value="split">Geteilter Dienst</option>
                <option value="hours">Arbeit zu bestimmten Uhrzeiten</option>
                <option value="hospitality">Nachtarbeit im Gastgewerbe (0 bis 6 Uhr)</option>
              </select>
            </Field>
            {v.what === 'split' && (
              <Field label="Pause zwischen den Teilen mindestens (Stunden)" htmlFor="al-gap" hint="Ab wann ein Dienst als geteilt gilt, steht im Kollektivvertrag, zum Beispiel ab 1,5 oder ab 3 Stunden.">
                <HoursInput id="al-gap" value={v.gap} onChange={(gap) => setV({ ...v, gap })} />
              </Field>
            )}
            {v.what === 'hours' && (
              <>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Von" htmlFor="al-start">
                    <input id="al-start" type="time" className="input" value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} required />
                  </Field>
                  <Field label="Bis" htmlFor="al-end">
                    <input id="al-end" type="time" className="input" value={v.end} onChange={(e) => setV({ ...v, end: e.target.value })} required />
                  </Field>
                </div>
                <p className="text-xs text-muted">Zum Beispiel 18:30 bis 20:00 im Handel. Mitternacht ist 00:00. Eine Nachtschicht zählt als ein Tag.</p>
                <label className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="mt-1" checked={v.mostly} onChange={(e) => setV({ ...v, mostly: e.target.checked })} />
                  <span>Nur für Schichten, die mindestens zur Hälfte in dieser Zeit liegen, zum Beispiel bei einer Zulage für die zweite Schicht</span>
                </label>
              </>
            )}
            {!hotel && (
              <>
                <Field label="An welchen Tagen" htmlFor="al-days">
                  <select id="al-days" className="input" value={v.days} onChange={(e) => setV({ ...v, days: e.target.value as Allowance['days'] })}>
                    <option value="all">An allen</option>
                    <option value="workdays">Montag bis Freitag, ohne Feiertage</option>
                    <option value="saturday">Samstag, ohne Feiertage</option>
                    <option value="off">Samstag, Sonntag und Feiertag</option>
                    <option value="sunday">Sonntag und Feiertag</option>
                  </select>
                </Field>
                <Field label={v.what === 'hours' ? 'Ab wie vielen Stunden in dieser Zeit (optional)' : 'Ab wie vielen Stunden am Tag (optional)'} htmlFor="al-min">
                  <HoursInput id="al-min" value={v.min} onChange={(min) => setV({ ...v, min })} />
                </Field>
                {v.unit !== TWELFTHS && (
                  <Field label="Bis höchstens (optional)" htmlFor="al-max" hint="Für Stufen, z. B. ein Betrag für mehr als 3 bis 9 Stunden und ein anderer darüber. „Mehr als 3“ schreibst du oben als 3:01.">
                    <HoursInput id="al-max" value={v.max} onChange={(max) => setV({ ...v, max })} />
                  </Field>
                )}
              </>
            )}
            {(departments.length > 0 || v.departmentId) && (
              <Field label="Für wen" htmlFor="al-dep">
                <select id="al-dep" className="input" value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
                  <option value="">Alle</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      Nur {d.name}
                    </option>
                  ))}
                  {v.departmentId && !departments.some((d) => d.id === v.departmentId) && <option value={v.departmentId}>Nur eine gelöschte Abteilung</option>}
                </select>
              </Field>
            )}
            {hotel ? (
              <Field label="Euro für die ganze Nacht" htmlFor="al-amount" hint="Der volle Zuschlag aus der Lohn- oder Gehaltsordnung. Fairhours rechnet ein Drittel für jedes Zeitfenster, in dem gearbeitet wurde (0 bis 2, 2 bis 4, 4 bis 6 Uhr), ein Sechstel bei Beginn ab 5 Uhr und nichts bei Beginn ab 5:30 Uhr.">
                <input id="al-amount" className="input" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} required placeholder="28,50" autoComplete="off" />
              </Field>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <Field label="Was gemeldet wird" htmlFor="al-unit">
                  <select id="al-unit" className="input" value={v.unit} onChange={(e) => setV({ ...v, unit: e.target.value as Allowance['unit'] })}>
                    <option value="st">Anzahl (Stück)</option>
                    <option value="d">Anzahl (Tage)</option>
                    {v.what !== 'split' && <option value="h">Stunden</option>}
                    <option value="eur">Betrag je Tag</option>
                    {maybeAway(v.what) && <option value={TWELFTHS}>Taggeld nach Stunden</option>}
                  </select>
                </Field>
                {v.unit === 'eur' || v.unit === TWELFTHS ? (
                  <Field label={v.unit === 'eur' ? 'Euro je Tag' : 'Euro für den ganzen Tag'} htmlFor="al-amount">
                    <input id="al-amount" className="input" inputMode="decimal" value={v.amount} onChange={(e) => setV({ ...v, amount: e.target.value })} required placeholder="12,50" autoComplete="off" />
                  </Field>
                ) : costsMore({ kind: v.what, unit: v.unit as string }) ? (
                  <Field label="Zuschlag in % (optional)" htmlFor="al-percent" hint="Nur für „Kosten“ und die Kosten im Dienstplan.">
                    <input id="al-percent" className="input" inputMode="decimal" value={v.percent} onChange={(e) => setV({ ...v, percent: e.target.value })} placeholder="50" autoComplete="off" />
                  </Field>
                ) : (
                  <span />
                )}
              </div>
            )}
            {v.unit === TWELFTHS && <p className="text-xs text-muted">Je angefangene Stunde ein Zwölftel, höchstens ein ganzer Tag je Kalendertag. Es zählt die Zeit vom Losfahren bis zum Zurückkommen, auch die Pausen. Was eine eingetragene Dienstreise an dem Tag bringt, wird abgezogen.</p>}
            <Field label="Gilt ab" htmlFor="al-from" hint={rules.some((r) => r.id === v.id && r.from < v.from) ? 'Für die Monate davor bleibt es, wie es war.' : undefined}>
              <select id="al-from" className="input" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })}>
                {months.map((m) => (
                  <option key={m} value={m}>
                    {monthText(m)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Lohnart (Nummer)" htmlFor="al-code">
              <input id="al-code" className="input" value={v.code} onChange={(e) => setV({ ...v, code: e.target.value })} maxLength={20} placeholder="optional" autoComplete="off" />
            </Field>
            <button className="btn-primary" disabled={busy || !v.label.trim() || !v.what}>
              {busy ? <Spinner /> : 'Speichern'}
            </button>
          </form>
        )}
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
      </div>
    </Sheet>
  );
}
