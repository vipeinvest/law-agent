'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { Field, Spinner } from '@/components/ui';
import { Sheet } from '@/components/Sheet';
import { describeStaffing, type StaffingRule } from '@/domain/staffing';
import { WEEKDAYS_SHORT } from '@/lib/format';

interface Named {
  id: string;
  name: string;
}
/** `around`: the clock; said on its own, as both times are the same for a moment while somebody types. Shifts then change at `start`. */
type Draft = Omit<StaffingRule, 'id' | 'people'> & { id?: string; people: string; around: boolean };
const EMPTY: Draft = { departmentId: null, projectId: null, days: [1, 2, 3, 4, 5], holidays: false, start: '09:00', end: '18:00', people: '1', qualificationId: null, around: false };

export const staffedPlace = (r: Pick<StaffingRule, 'departmentId' | 'projectId'>, departments: Named[], projects: Named[]): string =>
  (r.projectId ? projects.find((p) => p.id === r.projectId) : departments.find((d) => d.id === r.departmentId))?.name ?? 'Ganze Firma';

/** How many people it takes somewhere at least. Where the roster has fewer, it says so. */
export function Staffing({ rules, qualifications, departments, department, projects, onClose }: { rules: StaffingRule[]; qualifications: Named[]; departments: Named[]; /** the one on the page */ department: string | null; projects: Named[]; onClose: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<Draft | null>(rules.length ? null : { ...EMPTY, departmentId: department });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function send(method: 'POST' | 'DELETE', body: object): Promise<boolean> {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/staffing', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) setError(res ? d?.error || 'Nicht gespeichert.' : 'Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    else router.refresh();
    return !!res?.ok;
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    const people = Number(draft.people);
    if (!draft.days.length) return setError('Bitte mindestens einen Tag wählen.');
    const { around, ...rule } = draft;
    if (around && !draft.start) return setError('Bitte angeben, wann gewechselt wird.');
    if (!around && (!draft.start || !draft.end)) return setError('Bitte Beginn und Ende angeben.');
    if (!around && draft.start === draft.end) return setError('Beginn und Ende sind gleich. Geht es über den ganzen Tag, hake „Rund um die Uhr“ an.');
    if (!Number.isInteger(people) || people < 1 || people > 50) return setError('Bitte eine Zahl von 1 bis 50 angeben.');
    if (await send('POST', { ...rule, ...(around && { end: draft.start }), people })) setDraft(null);
  }
  return (
    <Sheet title="Mindestbesetzung" subtitle="Wie viele Leute braucht es wann? Wo weniger eingeteilt sind, steht es im Dienstplan." onClose={onClose}>
      {rules.length > 0 && (
        <ul className="divide-y divide-line mb-4" data-testid="staffing-rules">
          {rules.map((r) => (
            <li key={r.id} className="py-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <div className="min-w-0 mr-auto [overflow-wrap:anywhere]">
                <div className="font-medium">{staffedPlace(r, departments, projects)}</div>
                <div className="text-muted">{describeStaffing(r)}</div>
              </div>
              <button className="btn-ghost btn-sm underline" disabled={busy} onClick={() => { setError(null); setDraft({ ...r, people: String(r.people), ...(r.start === r.end ? { around: true, end: EMPTY.end } : { around: false }) }); }} aria-label={`Ändern: ${staffedPlace(r, departments, projects)}, ${describeStaffing(r)}`}>
                Ändern
              </button>
              <button className="btn-ghost btn-sm underline" disabled={busy} onClick={async () => { if (confirm('Diese Angabe löschen? Der Dienstplan selbst bleibt, wie er ist.') && (await send('DELETE', { id: r.id })) && draft?.id === r.id) setDraft(null); }} aria-label={`Löschen: ${staffedPlace(r, departments, projects)}, ${describeStaffing(r)}`}>
                Löschen
              </button>
            </li>
          ))}
        </ul>
      )}
      {draft ? (
        <form onSubmit={save} className="space-y-3" noValidate>
          {departments.length + projects.length > 0 && (
            <Field label="Wo?" htmlFor="sf-where">
              <select id="sf-where" className="input" value={draft.projectId ? `p:${draft.projectId}` : draft.departmentId ? `d:${draft.departmentId}` : ''} onChange={(e) => setDraft({ ...draft, departmentId: e.target.value.startsWith('d:') ? e.target.value.slice(2) : null, projectId: e.target.value.startsWith('p:') ? e.target.value.slice(2) : null })}>
                <option value="">Ganze Firma</option>
                {departments.length > 0 && (
                  <optgroup label="Abteilungen">
                    {departments.map((d) => (
                      <option key={d.id} value={`d:${d.id}`}>{d.name}</option>
                    ))}
                  </optgroup>
                )}
                {projects.length > 0 && (
                  <optgroup label="Projekte">
                    {projects.map((p) => (
                      <option key={p.id} value={`p:${p.id}`}>{p.name}</option>
                    ))}
                  </optgroup>
                )}
              </select>
            </Field>
          )}
          <div role="group" aria-label="Tage">
            <div className="label">Tage</div>
            <div className="flex flex-wrap gap-1">
              {WEEKDAYS_SHORT.map((name, i) => {
                const on = draft.days.includes(i + 1);
                return (
                  <button key={name} type="button" aria-pressed={on} onClick={() => setDraft({ ...draft, days: on ? draft.days.filter((d) => d !== i + 1) : [...draft.days, i + 1].sort() })} className={clsx('btn btn-sm border', on ? 'btn-secondary' : 'btn-ghost border-line')}>
                    {name}
                  </button>
                );
              })}
            </div>
            <label className="flex items-center gap-2 text-sm min-h-[2.75rem]">
              <input type="checkbox" checked={draft.holidays} onChange={(e) => setDraft({ ...draft, holidays: e.target.checked })} /> Auch an Feiertagen
            </label>
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={draft.around} onChange={(e) => setDraft({ ...draft, around: e.target.checked, start: e.target.checked ? '06:00' : EMPTY.start })} /> Rund um die Uhr
          </label>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
            {draft.around ? (
              <Field label="Wechsel um" htmlFor="sf-start">
                <input id="sf-start" type="time" className="input" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
              </Field>
            ) : (
              <>
                <Field label="Von" htmlFor="sf-start">
                  <input id="sf-start" type="time" className="input" value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} />
                </Field>
                <Field label="Bis" htmlFor="sf-end">
                  <input id="sf-end" type="time" className="input" value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} />
                </Field>
              </>
            )}
            <Field label="Personen" htmlFor="sf-people">
              <input id="sf-people" className="input" inputMode="numeric" value={draft.people} onChange={(e) => setDraft({ ...draft, people: e.target.value })} />
            </Field>
          </div>
          {qualifications.length > 0 && (
            <Field label="Mit Qualifikation" htmlFor="sf-needs" hint="Wer hier zählt, zählt auch bei den Angaben ohne Qualifikation mit.">
              <select id="sf-needs" className="input" value={draft.qualificationId ?? ''} onChange={(e) => setDraft({ ...draft, qualificationId: e.target.value || null })}>
                <option value="">egal</option>
                {qualifications.map((q) => (
                  <option key={q.id} value={q.id}>{q.name}</option>
                ))}
              </select>
            </Field>
          )}
          {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
          <div className="flex gap-2">
            <button className="btn-primary flex-1" disabled={busy}>{busy ? <Spinner /> : 'Speichern'}</button>
            {rules.length > 0 && (
              <button type="button" className="btn-ghost" onClick={() => { setError(null); setDraft(null); }}>
                Abbrechen
              </button>
            )}
          </div>
        </form>
      ) : (
        <>
          {error && <p role="alert" className="text-sm text-red-700 mb-3">{error}</p>}
          <button className="btn-secondary" onClick={() => { setError(null); setDraft({ ...EMPTY, departmentId: department }); }}>
            Weitere Angabe
          </button>
        </>
      )}
    </Sheet>
  );
}
