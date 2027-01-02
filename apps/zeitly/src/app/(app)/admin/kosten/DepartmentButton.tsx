'use client';
import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { parseEuro, type CostDepartment } from '@/domain/costs';
import { fmtNumber } from '@/lib/format';
import { Sheet } from '@/components/Sheet';
import { Field, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

interface Person {
  id: string;
  name: string;
  departmentId: string | null;
}
interface Props {
  people: Person[];
  departments: CostDepartment[];
  /** the department to change; without it a new one is added */
  edit?: CostDepartment;
  primary?: boolean;
}

function DepartmentButtonOpen(props: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // until the page shows what was saved, the sheet would open with the old values
  const [loading, startLoading] = useTransition();
  function saved() {
    setOpen(false);
    startLoading(() => router.refresh());
  }
  return (
    <>
      <button className={props.edit ? 'btn-ghost btn-sm shrink-0' : `${props.primary ? 'btn-primary' : 'btn-secondary'} btn-sm`} onClick={() => setOpen(true)} disabled={loading} aria-label={props.edit ? `${props.edit.name} bearbeiten` : undefined}>
        {props.edit ? 'Bearbeiten' : '+ Abteilung anlegen'}
      </button>
      {open && <DepartmentSheet {...props} onClose={() => setOpen(false)} onSaved={saved} />}
    </>
  );
}

function DepartmentSheet({ people, departments, edit, onClose, onSaved }: Props & { onClose: () => void; onSaved: () => void }) {
  /** What this sheet was opened with; only the difference is saved. */
  const [before] = useState(() => ({ ...edit, members: people.filter((p) => edit && p.departmentId === edit.id).map((p) => p.id) }));
  const [v, setV] = useState({ name: edit?.name ?? '', costCenter: edit?.costCenter ?? '', budget: edit?.weeklyBudget ? fmtNumber(edit.weeklyBudget) : '' });
  const [members, setMembers] = useState(before.members);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function send(method: 'POST' | 'DELETE', body: object) {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/departments', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r?.ok) return setError(d?.error || 'Nicht gespeichert: Keine Verbindung zum Server.');
    onSaved();
  }
  function save(e: FormEvent) {
    e.preventDefault();
    const budget = v.budget.trim() ? parseEuro(v.budget) : null;
    if (v.budget.trim() && (budget === null || budget > 10_000_000)) return setError('Bitte beim Wochenbudget einen Betrag in Euro angeben, z. B. 1.500.');
    const name = v.name.trim();
    const costCenter = v.costCenter.trim() || null;
    void send('POST', {
      id: before.id,
      ...(name !== before.name && { name }),
      ...(costCenter !== (before.costCenter ?? null) && { costCenter }),
      ...((budget || null) !== (before.weeklyBudget ?? null) && { weeklyBudget: budget }),
      add: members.filter((id) => !before.members.includes(id)),
      remove: before.members.filter((id) => !members.includes(id)),
    });
  }

  return (
    <Sheet title={edit ? edit.name : 'Neue Abteilung'} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <Field label="Name" htmlFor="d-name">
          <input id="d-name" className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} maxLength={60} required placeholder="z. B. Küche" />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Wochenbudget (EUR)" htmlFor="d-budget">
            <input id="d-budget" className="input" inputMode="decimal" value={v.budget} onChange={(e) => setV({ ...v, budget: e.target.value })} placeholder="kein Budget" />
          </Field>
          <Field label="Kostenstelle" htmlFor="d-cc">
            <input id="d-cc" className="input" value={v.costCenter} onChange={(e) => setV({ ...v, costCenter: e.target.value })} maxLength={40} placeholder="optional" />
          </Field>
        </div>
        <fieldset>
          <legend className="label">Wer gehört dazu?</legend>
          <ul className="max-h-60 overflow-auto border border-line rounded-lg divide-y divide-line">
            {people.map((p) => {
              const other = p.departmentId !== edit?.id && departments.find((d) => d.id === p.departmentId);
              return (
                <li key={p.id}>
                  <label className="flex items-center gap-3 px-3 py-2.5 text-sm">
                    <input type="checkbox" checked={members.includes(p.id)} onChange={(e) => setMembers(e.target.checked ? [...members, p.id] : members.filter((x) => x !== p.id))} />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      {p.name}
                      {other && <span className="text-muted"> (derzeit {other.name})</span>}
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
        </fieldset>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button className="btn-primary" disabled={busy || !v.name.trim()}>
            {busy ? <Spinner /> : 'Speichern'}
          </button>
          {edit && (
            <button type="button" className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => confirm(`Abteilung „${edit.name}“ löschen? Die Personen und ihre Zeiten bleiben, sie gehören dann zu keiner Abteilung.`) && void send('DELETE', { id: edit.id })}>
              Abteilung löschen
            </button>
          )}
        </div>
      </form>
    </Sheet>
  );
}

export const DepartmentButton = whileOpen(DepartmentButtonOpen);
