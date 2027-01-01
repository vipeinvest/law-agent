'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { parseEuro } from '@/domain/costs';
import { fmtAmount } from '@/domain/pay-items';
import { fmtEuro, fmtH } from '@/lib/format';
import { Field, Spinner } from '@/components/ui';
import { useAfterTrial } from '@/components/after-trial';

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
}
/** `cost` is without the `unrated` minutes of people who have no rate yet; `left` is what the customer's rate leaves after it, when both are known. */
type Month = { minutes: number; cost: number; unrated: number; left: number | null };
type Row = P & { id: string; now: Month; before: Month };

function Hours({ m }: { m: Month }) {
  return (
    <>
      {fmtH(m.minutes)}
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
const EMPTY: P = { code: '', name: '', customer: '', costCenter: '', color: '#1f5f5b', billable: false, active: true, rate: null, helperRate: null, travelRate: null };
const RATES = [
  { key: 'rate', label: 'Stundensatz netto (€)', example: 'z. B. 85' },
  { key: 'helperRate', label: 'Satz Lehrlinge, Hilfskräfte (€)', example: 'wie Stundensatz' },
  { key: 'travelRate', label: 'Satz Reisezeit (€)', example: 'wie Stundensatz' },
] as const;
const asText = (n: number | null) => (n === null ? '' : n.toFixed(2).replace('.', ',').replace(/,00$/, ''));

export function ProjectsTable({ projects }: { projects: Row[] }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [edit, setEdit] = useState<P | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [rates, setRates] = useState({ rate: '', helperRate: '', travelRate: '' });
  const open = (p: P) => {
    setErr(null);
    setRates({ rate: asText(p.rate), helperRate: asText(p.helperRate), travelRate: asText(p.travelRate) });
    setEdit({ id: p.id, code: p.code, name: p.name, customer: p.customer, costCenter: p.costCenter, color: p.color, billable: p.billable, active: p.active, rate: p.rate, helperRate: p.helperRate, travelRate: p.travelRate });
  };
  async function save() {
    if (!edit) return;
    const amounts = Object.fromEntries(RATES.map(({ key }) => [key, rates[key].trim() ? parseEuro(rates[key]) : null]));
    if (RATES.some(({ key }) => rates[key].trim() && (amounts[key] === null || amounts[key]! > 9999))) return setErr('Bitte den Stundensatz als Betrag angeben, z. B. 85 oder 85,50.');
    if (amounts.rate === null && (amounts.helperRate !== null || amounts.travelRate !== null)) return setErr('Bitte auch den Stundensatz angeben. Die anderen Sätze gelten nur an seiner Stelle.');
    setBusy(true);
    setErr(null);
    const res = await fetch('/api/admin/projects', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...edit, customer: edit.customer || null, costCenter: edit.costCenter || null, color: edit.color || null, ...amounts }) });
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
            <button className="btn-primary btn-sm" onClick={() => open(EMPTY)}>
              + Projekt anlegen
            </button>
          ) : (
            <div className="grid sm:grid-cols-3 lg:grid-cols-4 gap-3 items-end">
              <Field label="Kürzel" htmlFor="p-code">
                <input id="p-code" className="input uppercase" value={edit.code} onChange={(e) => setEdit({ ...edit, code: e.target.value })} maxLength={30} />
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
              {RATES.map(({ key, label, example }) => (
                <Field key={key} label={label} htmlFor={`p-${key}`}>
                  <input id={`p-${key}`} className="input" inputMode="decimal" placeholder={example} value={rates[key]} onChange={(e) => setRates({ ...rates, [key]: e.target.value })} />
                </Field>
              ))}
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
        </div>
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
              <th scope="col">Voriger Monat</th>
              <th scope="col">Dieser Monat</th>
              <th scope="col">
                <span className="sr-only">Aktionen</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {projects.map((p) => (
              <tr key={p.id} className={p.active ? '' : 'opacity-60'}>
                <td>
                  <span className="inline-flex items-center gap-2 font-medium">
                    <span className="w-3 h-3 rounded-full" style={{ background: p.color || '#999' }} />
                    {p.code}
                  </span>
                  {!p.active && <span className="ml-2 text-xs text-muted">archiviert</span>}
                </td>
                <td data-label="Name">{p.name}</td>
                <td data-label="Kunde">{p.customer || '–'}</td>
                <td data-label="Kostenstelle">{p.costCenter || '–'}</td>
                <td data-label="Verrechenbar">
                  {p.billable ? 'ja' : 'nein'}
                  {p.rate !== null && <span className="block text-xs text-muted">{fmtAmount(p.rate, 'eur')} je Stunde</span>}
                </td>
                <td data-label="Voriger Monat" className="tabular-nums">
                  <Hours m={p.before} />
                </td>
                <td data-label="Dieser Monat" className="tabular-nums">
                  <Hours m={p.now} />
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
      </div>
    </div>
  );
}
