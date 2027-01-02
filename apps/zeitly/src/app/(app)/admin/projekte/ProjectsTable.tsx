'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { parseEuro } from '@/domain/costs';
import { formatHoursInput, parseHours } from '@/domain/hours';
import { fmtAmount } from '@/domain/pay-items';
import { fmtEuro, fmtH } from '@/lib/format';
import { Field, Spinner } from '@/components/ui';
import { useAfterTrial } from '@/components/after-trial';
import { ProjectList } from './ProjectList';

interface P {
  id?: string;
  code: string;
  name: string;
  customer: string | null;
  costCenter: string | null;
  color: string | null;
  billable: boolean;
  active: boolean;
  /** Euros an hour, without tax. */
  rate: number | null;
  /** Only where they differ from the rate. */
  helperRate: number | null;
  travelRate: number | null;
  /** The rate goes by the group of whoever worked. */
  byGroup: boolean;
  /** Instead of a rate: what the customer pays a month. */
  monthlyPrice: number | null;
  /** The hours a month that were planned for it. */
  plannedMinutes: number | null;
  /** For the whole project: the fee, the hours, and those spent before they were kept here. */
  fixedPrice: number | null;
  budgetMinutes: number | null;
  priorMinutes: number | null;
}
/** `cost` is without the `unrated` minutes of people who have no rate yet; `left` is what the customer's rate leaves after it, when both are known. */
type Month = { minutes: number; cost: number; unrated: number; left: number | null };
/** How far the hours for the whole project are used. */
export interface Used {
  done: number;
  left: number;
  share: number;
  used: string;
}
type Row = P & { id: string; now: Month; before: Month; progress: Used | null };
type Billing = 'hour' | 'group' | 'month' | 'fixed';

function Hours({ m, planned }: { m: Month; planned: number | null }) {
  const beyond = m.minutes - (planned ?? 0);
  return (
    <>
      {fmtH(m.minutes)}
      {planned !== null && planned > 0 && (
        <span className={clsx('block text-xs whitespace-normal', beyond > 0 ? 'text-red-700 font-medium' : 'text-muted')}>{beyond > 0 ? `${fmtH(beyond)} mehr als kalkuliert` : `von ${fmtH(planned)} kalkuliert`}</span>
      )}
      {m.cost > 0 && (
        <span className="block text-xs text-muted">
          {m.unrated > 0 && 'mindestens '}
          {fmtEuro(m.cost)} Personal
        </span>
      )}
      {m.left !== null && <span className={clsx('block text-xs', m.left < 0 ? 'text-red-700 font-medium' : 'text-muted')}>{m.left < 0 ? `${fmtEuro(-m.left)} Verlust` : `${fmtEuro(m.left)} bleiben`}</span>}
    </>
  );
}
/** "62 %", a bar and what is left. */
export function Budget({ u, total }: { u: Used; total: number }) {
  const tone = u.left < 0 ? 'bg-red-700' : u.share >= 0.8 ? 'bg-amber-500' : 'bg-brand';
  return (
    <span className="block">
      {u.used} <span className="text-xs text-muted">von {fmtH(total)}</span>
      <span aria-hidden className="block h-1.5 w-28 max-w-full rounded-full bg-line overflow-hidden my-1">
        <span className={clsx('block h-full rounded-full', tone)} style={{ width: `${Math.min(100, u.share * 100)}%` }} />
      </span>
      <span className={clsx('block text-xs', u.left < 0 ? 'text-red-700 font-medium' : 'text-muted')}>{u.left < 0 ? `${fmtH(-u.left)} darüber` : `${fmtH(u.left)} übrig`}</span>
    </span>
  );
}
const EMPTY: P = { code: '', name: '', customer: '', costCenter: '', color: '#1f5f5b', billable: false, active: true, rate: null, helperRate: null, travelRate: null, byGroup: false, monthlyPrice: null, plannedMinutes: null, fixedPrice: null, budgetMinutes: null, priorMinutes: null };
const RATES = [
  { key: 'rate', label: 'Stundensatz netto (€)', example: 'z. B. 85' },
  { key: 'helperRate', label: 'Satz Lehrlinge, Hilfskräfte (€)', example: 'wie Stundensatz' },
  { key: 'travelRate', label: 'Satz Reisezeit (€)', example: 'wie Stundensatz' },
] as const;
const asText = (n: number | null) => (n === null ? '' : n.toFixed(2).replace('.', ',').replace(/,00$/, ''));

/** From so many on a list is searched and not read. */
const MANY = 10;

export function ProjectsTable({ projects }: { projects: Row[] }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [edit, setEdit] = useState<P | null>(null);
  const [list, setList] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rates, setRates] = useState({ rate: '', helperRate: '', travelRate: '' });
  const [billing, setBilling] = useState<Billing>('hour');
  const [whole, setWhole] = useState({ fixed: '', budget: '', prior: '' });
  const [monthly, setMonthly] = useState('');
  const [planned, setPlanned] = useState('');
  const [find, setFind] = useState('');
  const [closed, setClosed] = useState(false);
  const budgets = projects.some((p) => p.progress);
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const found = projects.filter((p) => words.every((w) => [p.code, p.name, p.customer, p.costCenter].some((x) => x?.toLowerCase().includes(w))));
  // over the years most of them are closed: they are found, but not in the way
  const old = (p: Row) => !p.active && !p.now.minutes && !p.before.minutes;
  const hidden = words.length || closed ? 0 : found.filter(old).length;
  const shown = hidden ? found.filter((p) => !old(p)) : found;
  const first = useRef<HTMLInputElement>(null);
  // the form is above the list, and the button may be far down in it
  useEffect(() => {
    first.current?.focus();
  }, [edit?.id]);
  const open = (p: P) => {
    setErr(null);
    setRates({ rate: asText(p.rate), helperRate: asText(p.helperRate), travelRate: asText(p.travelRate) });
    setBilling(p.fixedPrice !== null ? 'fixed' : p.monthlyPrice !== null ? 'month' : p.byGroup ? 'group' : 'hour');
    setWhole({ fixed: asText(p.fixedPrice), budget: p.budgetMinutes ? formatHoursInput(p.budgetMinutes) : '', prior: p.priorMinutes ? formatHoursInput(p.priorMinutes) : '' });
    setMonthly(asText(p.monthlyPrice));
    setPlanned(p.plannedMinutes ? formatHoursInput(p.plannedMinutes) : '');
    setEdit({ id: p.id, code: p.code, name: p.name, customer: p.customer, costCenter: p.costCenter, color: p.color, billable: p.billable, active: p.active, rate: p.rate, helperRate: p.helperRate, travelRate: p.travelRate, byGroup: p.byGroup, monthlyPrice: p.monthlyPrice, plannedMinutes: p.plannedMinutes, fixedPrice: p.fixedPrice, budgetMinutes: p.budgetMinutes, priorMinutes: p.priorMinutes });
  };
  const asked = RATES.filter(({ key }) => billing === 'hour' || (billing === 'group' && key === 'travelRate'));
  async function save() {
    if (!edit) return;
    const amounts = Object.fromEntries(RATES.map((r) => [r.key, asked.includes(r) && rates[r.key].trim() ? parseEuro(rates[r.key]) : null]));
    const monthlyPrice = billing === 'month' && monthly.trim() ? parseEuro(monthly) : null;
    const fixedPrice = billing === 'fixed' && whole.fixed.trim() ? parseEuro(whole.fixed) : null;
    // hours of a month are for prices of a month, those of the whole project for all others
    const plannedMinutes = billing !== 'fixed' && planned.trim() ? parseHours(planned) : null;
    const [budgetMinutes, priorMinutes] = [whole.budget, whole.prior].map((t) => (billing !== 'month' && t.trim() ? parseHours(t) : null));
    if (billing === 'month' && (monthlyPrice === null || monthlyPrice > 999_999)) return setErr('Bitte die Pauschale als Betrag angeben, z. B. 980 oder 1.240,50.');
    if (billing === 'fixed' && (fixedPrice === null || fixedPrice > 99_999_999)) return setErr('Bitte den Festpreis als Betrag angeben, z. B. 48.000 oder 9.850,50.');
    if (billing !== 'month' && ((whole.budget.trim() && budgetMinutes === null) || (whole.prior.trim() && priorMinutes === null))) return setErr('Bitte die Stunden für das ganze Projekt als Zahl angeben, z. B. 520 oder 37,5.');
    if (billing !== 'fixed' && planned.trim() && plannedMinutes === null) return setErr('Bitte die kalkulierten Stunden als Zahl angeben, z. B. 40 oder 22,5.');
    if (asked.some(({ key }) => rates[key].trim() && (amounts[key] === null || amounts[key]! > 9999))) return setErr('Bitte den Stundensatz als Betrag angeben, z. B. 85 oder 85,50.');
    if (billing === 'hour' && amounts.rate === null && (amounts.helperRate !== null || amounts.travelRate !== null)) return setErr('Bitte auch den Stundensatz angeben. Die anderen Sätze gelten nur an seiner Stelle.');
    setBusy(true);
    setErr(null);
    const res = await fetch('/api/admin/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...edit, customer: edit.customer || null, costCenter: edit.costCenter || null, color: edit.color || null, ...amounts, byGroup: billing === 'group', monthlyPrice, plannedMinutes, fixedPrice, budgetMinutes, priorMinutes }) });
    setBusy(false);
    if (!res.ok) return setErr((await res.json().catch(() => ({}))).error || 'Fehler');
    setEdit(null);
    router.refresh();
  }
  return (
    <div className="space-y-4">
      {!over && (
        <div className="card p-4 sm:p-5">
          <h2 className="font-semibold mb-3">{edit?.id ? 'Projekt bearbeiten' : 'Neues Projekt'}</h2>
          {!edit ? (
            <div className="flex flex-wrap gap-2">
              <button className="btn-primary btn-sm" onClick={() => open(EMPTY)}>
                + Projekt anlegen
              </button>
              <button className="btn-secondary btn-sm" onClick={() => setList(!list)} aria-expanded={list}>
                Mehrere auf einmal
              </button>
              <Link className="btn-ghost btn-sm" href="/admin/projekte/saetze">
                Stundensätze je Gruppe
              </Link>
            </div>
          ) : (
            <div className="grid sm:grid-cols-3 lg:grid-cols-4 gap-3 items-end">
              <Field label="Kürzel" htmlFor="p-code">
                <input id="p-code" ref={first} className="input uppercase" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} maxLength={30} />
              </Field>
              <Field label="Name" htmlFor="p-name">
                <input id="p-name" className="input" value={edit.name} onChange={(e) => setEdit({ ...edit, name: e.target.value })} />
              </Field>
              <Field label="Kunde" htmlFor="p-cust">
                <input id="p-cust" className="input" value={edit.customer ?? ''} onChange={(e) => setEdit({ ...edit, customer: e.target.value })} />
              </Field>
              <Field label="Kostenstelle" htmlFor="p-cc">
                <input id="p-cc" className="input" value={edit.costCenter ?? ''} onChange={(e) => setEdit({ ...edit, costCenter: e.target.value })} />
              </Field>
              <Field label="Abrechnung" htmlFor="p-flat">
                <select id="p-flat" className="input" value={billing} onChange={(e) => setBilling(e.target.value as Billing)}>
                  <option value="hour">nach Stunden, ein Satz</option>
                  <option value="group">nach Stunden, Satz je Gruppe</option>
                  <option value="month">Pauschale im Monat</option>
                  <option value="fixed">Festpreis für das ganze Projekt</option>
                </select>
              </Field>
              {billing === 'month' && (
                <Field label="Pauschale im Monat netto (€)" htmlFor="p-month">
                  <input id="p-month" className="input" inputMode="decimal" placeholder="z. B. 980" value={monthly} onChange={(e) => setMonthly(e.target.value)} />
                </Field>
              )}
              {billing === 'fixed' && (
                <Field label="Festpreis netto (€)" htmlFor="p-fixed">
                  <input id="p-fixed" className="input" inputMode="decimal" placeholder="z. B. 48.000" value={whole.fixed} onChange={(e) => setWhole({ ...whole, fixed: e.target.value })} />
                </Field>
              )}
              {asked.map(({ key, label, example }) => (
                <Field key={key} label={label} htmlFor={`p-${key}`}>
                  <input id={`p-${key}`} className="input" inputMode="decimal" placeholder={billing === 'group' ? 'wie die Gruppe' : example} value={rates[key]} onChange={(e) => setRates({ ...rates, [key]: e.target.value })} />
                </Field>
              ))}
              {billing !== 'month' && (
                <>
                  <Field label="Stundenbudget für das ganze Projekt" htmlFor="p-budget">
                    <input id="p-budget" className="input" inputMode="decimal" placeholder="z. B. 520" value={whole.budget} onChange={(e) => setWhole({ ...whole, budget: e.target.value })} />
                  </Field>
                  <Field label="Davon vor Fairhours geleistet" htmlFor="p-prior">
                    <input id="p-prior" className="input" inputMode="decimal" placeholder="z. B. 120" value={whole.prior} onChange={(e) => setWhole({ ...whole, prior: e.target.value })} />
                  </Field>
                </>
              )}
              {billing !== 'fixed' && (
                <Field label="Kalkulierte Stunden im Monat" htmlFor="p-plan">
                  <input id="p-plan" className="input" inputMode="decimal" placeholder="z. B. 40" value={planned} onChange={(e) => setPlanned(e.target.value)} />
                </Field>
              )}
              <Field label="Farbe" htmlFor="p-col">
                <input id="p-col" type="color" className="input h-11 p-1" value={edit.color ?? '#1f5f5b'} onChange={(e) => setEdit({ ...edit, color: e.target.value })} />
              </Field>
              <div className="space-y-1 text-sm">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={edit.billable} onChange={(e) => setEdit({ ...edit, billable: e.target.checked })} /> verrechenbar
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={edit.active} onChange={(e) => setEdit({ ...edit, active: e.target.checked })} /> aktiv
                </label>
              </div>
              {billing === 'group' && (
                <p className="sm:col-span-3 lg:col-span-4 text-sm text-muted">
                  Zum Beispiel Projektleitung 120 €, Zeichnen 75 €. Wer zu welcher Gruppe gehört, steht unter <Link className="underline" href="/admin/projekte/saetze">Stundensätze je Gruppe</Link>.
                </p>
              )}
              <div className="sm:col-span-3 lg:col-span-4 flex flex-wrap gap-2">
                <button className="btn-primary btn-sm" onClick={save} disabled={busy || !edit.code || !edit.name}>
                  {busy ? <Spinner /> : 'Speichern'}
                </button>
                <button className="btn-ghost btn-sm" onClick={() => setEdit(null)}>
                  Abbrechen
                </button>
                {err && <span role="alert" className="text-sm text-red-700 self-center">{err}</span>}
              </div>
            </div>
          )}
          {!edit && list && <ProjectList done={() => setList(false)} />}
        </div>
      )}
      {projects.length >= MANY && (
        <Field label="Projekt oder Kunde suchen" htmlFor="p-find">
          <input id="p-find" type="search" className="input" value={find} onChange={(e) => setFind(e.target.value)} />
        </Field>
      )}
      <div className="card overflow-x-auto p-2">
        <table className="table table-stack stack-3 sm:min-w-[560px]">
          <thead>
            <tr>
              <th scope="col">Kürzel</th>
              <th scope="col">Name</th>
              <th scope="col">Kunde</th>
              <th scope="col">Kostenstelle</th>
              <th scope="col">Verrechenbar</th>
              {budgets && <th scope="col">Budget</th>}
              <th scope="col">Voriger Monat</th>
              <th scope="col">Dieser Monat</th>
              <th scope="col">
                <span className="sr-only">Aktionen</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {shown.map((p) => (
              <tr key={p.id} className={p.active ? '' : 'opacity-60'}>
                <td>
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3 h-3 rounded-full" style={{ background: p.color || '#999' }} />
                    {p.code}
                  </span>
                  {!p.active && <span className="ml-2 text-xs text-muted">abgeschlossen</span>}
                </td>
                <td data-label="Name">{p.name}</td>
                <td data-label="Kunde">{p.customer || '–'}</td>
                <td data-label="Kostenstelle">{p.costCenter || '–'}</td>
                <td data-label="Verrechenbar">
                  {p.billable ? 'ja' : 'nein'}
                  {p.byGroup && <span className="block text-xs text-muted">Satz je Gruppe</span>}
                  {p.rate !== null && <span className="block text-xs text-muted">{fmtAmount(p.rate, 'eur')} je Stunde</span>}
                  {p.monthlyPrice !== null && <span className="block text-xs text-muted">{fmtAmount(p.monthlyPrice, 'eur')} im Monat</span>}
                  {p.fixedPrice !== null && <span className="block text-xs text-muted">{fmtAmount(p.fixedPrice, 'eur')} Festpreis</span>}
                </td>
                {budgets && (
                  <td data-label="Budget" className="tabular-nums">
                    {p.progress ? <Budget u={p.progress} total={p.budgetMinutes!} /> : '–'}
                  </td>
                )}
                <td data-label="Voriger Monat" className="tabular-nums">
                  <Hours m={p.before} planned={p.plannedMinutes} />
                </td>
                <td data-label="Dieser Monat" className="tabular-nums">
                  <Hours m={p.now} planned={p.plannedMinutes} />
                </td>
                <td className="sm:text-right stack-full">
                  <div className="flex flex-wrap sm:justify-end gap-1">
                    <Link className="btn-ghost btn-sm" href={`/admin/projekte/${p.id}`} aria-label={`Stunden von ${p.name}`}>
                      Stunden
                    </Link>
                    {!over && (
                      <button className="btn-ghost btn-sm" onClick={() => open(p)} aria-label={`${p.name} bearbeiten`}>
                        Bearbeiten
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        {hidden > 0 && (
          <button type="button" className="btn-ghost btn-sm m-1" onClick={() => setClosed(true)}>
            {hidden === 1 ? '1 abgeschlossenes Projekt zeigen' : `${hidden} abgeschlossene Projekte zeigen`}
          </button>
        )}
        {words.length > 0 && !shown.length && <p className="p-3 text-sm text-muted">Nichts gefunden.</p>}
      </div>
    </div>
  );
}
