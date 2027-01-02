'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { parseDays } from '@/domain/hours';
import type { MissingDetails } from '@/lib/staff-details';
import { whileOpen } from '@/components/after-trial';
import { send } from './send';

type Row = { number: string; days: string };
const EMPTY: Row = { number: '', days: '' };

/** Only what is filled in is saved, person by person: what worked disappears from the list, the rest stays with its reason. */
function DetailsTableOpen({ people, month: thisMonth }: { people: MissingDetails[]; month: string }) {
  const router = useRouter();
  const [rows, setRows] = useState<Record<string, Row>>({});
  const [month, setMonth] = useState(thisMonth);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const row = (id: string) => rows[id] ?? EMPTY;
  const set = (id: string, change: Partial<Row>) => {
    setRows((all) => ({ ...all, [id]: { ...(all[id] ?? EMPTY), ...change } }));
    setErrors(({ [id]: _, ...rest }) => rest);
  };
  const vacation = people.some((p) => p.vacation);
  // vacation before that day is no longer taken off, so the proposal would be too much
  const most = (p: MissingDetails) => (p.vacation?.taken && p.vacation.taken < `${month}-01` ? undefined : p.vacation?.most[month.slice(0, 4)]);
  const asText = (n: number) => String(n).replace('.', ',');
  const proposed = people.filter((p) => most(p) !== undefined && !row(p.id).days.trim());
  const propose = (list: MissingDetails[]) => {
    for (const p of list) set(p.id, { days: asText(most(p)!) });
    setMsg(null);
  };
  const numbers = people.some((p) => p.number);
  const filled = people.filter((p) => (p.number && row(p.id).number.trim()) || (p.vacation && row(p.id).days.trim()));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    const wrong: Record<string, string> = {};
    for (const p of filled) if (p.vacation && row(p.id).days.trim() && parseDays(row(p.id).days) === null) wrong[p.id] = 'Bitte die Tage als Zahl angeben, z. B. 12,5.';
    if (Object.keys(wrong).length) return setErrors(wrong);
    if (filled.some((p) => p.vacation && row(p.id).days.trim()) && !/^\d{4}-\d{2}$/.test(month)) return setMsg('Bitte den Monat angeben, für den der Urlaub gilt.');
    setBusy(true);
    let saved = 0;
    const failed: Record<string, string> = {};
    for (const p of filled) {
      const { number, days } = row(p.id);
      const problems: string[] = [];
      if (p.number && number.trim()) {
        const error = await send('PATCH', '/api/admin/users', { id: p.id, personnelNo: number.trim() });
        if (error) problems.push(error);
        else setRows((all) => ({ ...all, [p.id]: { ...(all[p.id] ?? EMPTY), number: '' } }));
      }
      if (p.vacation && days.trim()) {
        const error = await send('POST', '/api/admin/vacation', { userId: p.id, kind: 'start', date: `${month}-01`, days: parseDays(days), note: null });
        if (error) problems.push(error);
        else setRows((all) => ({ ...all, [p.id]: { ...(all[p.id] ?? EMPTY), days: '' } }));
      }
      if (problems.length) failed[p.id] = problems.join(' ');
      else saved++;
    }
    setErrors(failed);
    setBusy(false);
    setMsg(`${saved === 1 ? '1 Person' : `${saved} Personen`} gespeichert.${Object.keys(failed).length ? ' Der Rest steht noch in der Liste.' : ''}`);
    router.refresh();
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {vacation && (
        <div className="max-w-xs">
          <Field label="Resturlaub: Stand am Ersten von" htmlFor="d-month" hint="Offene Tage samt dem heurigen Anspruch. Urlaub ab diesem Tag zieht Fairhours selbst ab, Urlaub davor nicht mehr.">
            <input id="d-month" type="month" className="input" value={month} onChange={(e) => setMonth(e.target.value)} required pattern="\d{4}-\d{2}" />
          </Field>
        </div>
      )}
      {proposed.length > 1 && (
        <div className="text-sm rounded-lg px-3 py-2 bg-blue-50 text-blue-900" data-testid="vacation-proposal">
          <p>{proposed.length} Personen sind noch nicht lange da. Hatten sie noch keinen Urlaub, ist offen, was seit dem Eintritt dazugekommen ist. Das kann Fairhours einsetzen, du prüfst es vor dem Speichern.</p>
          <button type="button" className="btn-secondary btn-sm mt-2" onClick={() => propose(proposed)} disabled={busy}>
            Vorschlag bei {proposed.length} Personen einsetzen
          </button>
        </div>
      )}
      <ul className="divide-y divide-line" data-testid="missing-details">
        {people.map((p) => (
          <li key={p.id} className="py-3 grid gap-x-4 gap-y-2 sm:grid-cols-[minmax(0,1fr)_10rem_10rem] sm:items-center">
            <span className="font-medium text-sm [overflow-wrap:anywhere]">{p.name}</span>
            <div className="grid grid-cols-2 gap-3 sm:contents">
              {numbers && <span>{p.number && <input className="input" aria-label={`Personalnummer von ${p.name}`} placeholder="Pers.-Nr." maxLength={40} value={row(p.id).number} onChange={(e) => set(p.id, { number: e.target.value })} />}</span>}
              {vacation && <span>{p.vacation && <input className="input" aria-label={`Offene Urlaubstage von ${p.name}`} placeholder="Tage offen" inputMode="decimal" value={row(p.id).days} onChange={(e) => set(p.id, { days: e.target.value })} />}</span>}
            </div>
            {most(p) !== undefined && !row(p.id).days.trim() && (
              <p className="text-xs text-muted sm:col-span-3 sm:text-right">
                Ohne Urlaub bisher:{' '}
                <button type="button" className="underline min-h-[2.75rem] sm:min-h-0" onClick={() => propose([p])} disabled={busy} aria-label={`${asText(most(p)!)} offene Tage bei ${p.name} einsetzen`}>
                  {asText(most(p)!)} {most(p) === 1 ? 'Tag' : 'Tage'} einsetzen
                </button>
              </p>
            )}
            {errors[p.id] && (
              <p role="alert" className="text-sm text-red-700 sm:col-span-3">
                {errors[p.id]}
              </p>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={busy || !filled.length}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span className="text-sm text-muted">Was du leer lässt, bleibt offen.</span>
      </div>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
    </form>
  );
}

export const DetailsTable = whileOpen(DetailsTableOpen);
