'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useAfterTrial } from '@/components/after-trial';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import { DATE_KINDS, DATE_LABELS, LEAD_DAYS, LEADS, leaveText, probationEnd, settledBy, type ContractDate, type DateKind } from '@/domain/contract-dates';
import { diffDays } from '@/domain/time';
import { fmtDate } from '@/lib/format';

const leadText = (n: number) => (n === 7 ? 'eine Woche vorher' : n % 7 === 0 && n ? `${n / 7} Wochen vorher` : n === 1 ? 'einen Tag vorher' : `${n} Tage vorher`);
const url = '/api/admin/contract-dates';

/** Days in the contract of one person that somebody has to think of, and when Fairhours points them out. */
export function ContractDates({ userId, name, startDate, endDate, today, dates }: { userId: string; name: string; startDate?: string | null; endDate?: string | null; today: string; dates: ContractDate[] }) {
  const router = useRouter();
  const over = useAfterTrial();
  const [edit, setEdit] = useState<ContractDate | 'new' | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function send(method: 'POST' | 'PUT' | 'PATCH' | 'DELETE', body: object, key: string) {
    setBusy(key);
    setError(null);
    const r = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(null);
    if (!r?.ok) return setError(d?.error || 'Nicht gespeichert: Keine Verbindung zum Server.');
    setEdit(null);
    router.refresh();
  }
  const open = dates.filter((d) => !d.done);
  return (
    <Card title="Termine im Vertrag" action={!over && !edit && <button className="btn-secondary btn-sm" onClick={() => setEdit('new')}>Termin eintragen</button>}>
      {!dates.length && !edit && <p className="text-sm text-muted">Ende der Probezeit, einer Befristung oder etwas anderes: Fairhours erinnert dich rechtzeitig auf der Startseite und per E-Mail.</p>}
      {dates.length > 0 && (
        <ul className="divide-y divide-line text-sm" data-testid="contract-dates">
          {dates.map((d) => (
            <li key={d.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 break-words">
                <span className={d.done ? 'text-muted line-through' : 'font-medium'}>{d.label ?? DATE_LABELS[d.kind]}</span>: {fmtDate(d.due)}{' '}
                {d.done ? <Badge tone="gray">erledigt</Badge> : settledBy(d, endDate, today) ? <span className="text-muted">· erledigt sich mit dem Austritt am {fmtDate(endDate!)}</span> : d.due < today ? <Badge tone="red">vorbei</Badge> : <span className="text-muted">· {d.remindOn > today ? `Erinnerung am ${fmtDate(d.remindOn)}` : 'steht auf der Startseite'}</span>}
              </span>
              {!over && (
                <span className="flex flex-wrap gap-1">
                  {d.kind === 'fixed_term' && !d.done && !endDate && (
                    <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => confirm(leaveText([name], fmtDate(d.due))) && send('PUT', { ids: [d.id] }, `${d.id}-end`)}>
                      {busy === `${d.id}-end` ? <Spinner /> : 'Als Austritt eintragen'}
                    </button>
                  )}
                  <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => send('PATCH', { id: d.id, done: !d.done }, d.id)}>
                    {busy === d.id ? <Spinner /> : d.done ? 'Wieder öffnen' : 'Erledigt'}
                  </button>
                  {!d.done && (
                    <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => setEdit(d)}>
                      Ändern
                    </button>
                  )}
                  <button className="btn-ghost btn-sm text-red-700" disabled={!!busy} onClick={() => confirm(`„${d.label ?? DATE_LABELS[d.kind]}“ am ${fmtDate(d.due)} löschen?`) && send('DELETE', { id: d.id }, d.id)}>
                    Löschen
                  </button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-700 mt-2">
          {error}
        </p>
      )}
      {edit && <DateForm key={edit === 'new' ? 'new' : edit.id} initial={edit === 'new' ? null : edit} taken={open.map((d) => d.kind)} startDate={startDate} today={today} name={name} busy={busy === 'form'} onSave={(body) => send('POST', { userId, ...body }, 'form')} onCancel={() => setEdit(null)} onProblem={setError} />}
    </Card>
  );
}

function DateForm({ initial, taken, startDate, today, name, busy, onSave, onCancel, onProblem }: { initial: ContractDate | null; taken: DateKind[]; startDate?: string | null; today: string; name: string; busy: boolean; onSave: (body: object) => void; onCancel: () => void; onProblem: (text: string | null) => void }) {
  // one trial period and one fixed term at a time
  const kinds = initial ? [initial.kind] : DATE_KINDS.filter((k) => k === 'other' || !taken.includes(k));
  const month = startDate ? probationEnd(startDate, '1m') : '';
  const first = initial?.kind ?? (month >= today && kinds.includes('probation') ? 'probation' : kinds.find((k) => k !== 'probation')!);
  const suggested = (kind: DateKind) => (kind === 'probation' && month >= today ? month : '');
  const [v, setV] = useState({ kind: first, label: initial?.label ?? '', due: initial?.due ?? suggested(first), lead: initial ? diffDays(initial.remindOn, initial.due) : LEAD_DAYS[first] });
  const leads = [...new Set([...LEADS, v.lead])].sort((a, b) => a - b);

  function save(e: FormEvent) {
    e.preventDefault();
    onProblem(null);
    if (v.kind === 'other' && !v.label.trim()) return onProblem('Bitte angeben, woran erinnert werden soll.');
    if (!v.due) return onProblem('Bitte den Tag angeben.');
    onSave({ ...(initial && { id: initial.id }), kind: v.kind, ...(v.kind === 'other' && { label: v.label.trim() }), due: v.due, lead: v.lead });
  }
  return (
    <form onSubmit={save} className="mt-3 pt-3 border-t border-line grid sm:grid-cols-2 gap-3" aria-label={`Termin im Vertrag von ${name}`}>
      <Field label="Was" htmlFor="cd-kind">
        <select id="cd-kind" className="input" value={v.kind} disabled={!!initial} onChange={(e) => setV({ ...v, kind: e.target.value as DateKind, due: v.due && v.due !== suggested(v.kind) ? v.due : suggested(e.target.value as DateKind), lead: LEAD_DAYS[e.target.value as DateKind] })}>
          {kinds.map((k) => (
            <option key={k} value={k}>
              {DATE_LABELS[k]}
            </option>
          ))}
        </select>
      </Field>
      {v.kind === 'other' && (
        <Field label="Woran erinnern?" htmlFor="cd-label" hint="Sehen nur Admins und Inhaber:innen. In der Datenauskunft bekommt es auch die Person selbst.">
          <input id="cd-label" className="input" maxLength={80} value={v.label} onChange={(e) => setV({ ...v, label: e.target.value })} placeholder="z. B. Dienstwagen: Vereinbarung läuft aus" />
        </Field>
      )}
      <Field label={v.kind === 'other' ? 'Tag' : 'Letzter Tag'} htmlFor="cd-due" hint={v.kind === 'probation' ? 'Bei den meisten Verträgen höchstens ein Monat, in der Lehre drei; mit geblockter Berufsschule in dieser Zeit die ersten sechs Wochen im Betrieb. Es gilt, was im Vertrag oder Kollektivvertrag steht.' : v.kind === 'fixed_term' ? 'Eine zweite Befristung gleich danach braucht einen sachlichen Grund.' : undefined}>
        <input id="cd-due" type="date" className="input" min={today} value={v.due} onChange={(e) => setV({ ...v, due: e.target.value })} />
      </Field>
      <Field label="Erinnern" htmlFor="cd-lead">
        <select id="cd-lead" className="input" value={v.lead} onChange={(e) => setV({ ...v, lead: Number(e.target.value) })}>
          {leads.map((n) => (
            <option key={n} value={n}>
              {leadText(n)}
            </option>
          ))}
        </select>
      </Field>
      <div className="sm:col-span-2 flex flex-wrap gap-2">
        <button className="btn-primary" disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <button type="button" className="btn-ghost" onClick={onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}
