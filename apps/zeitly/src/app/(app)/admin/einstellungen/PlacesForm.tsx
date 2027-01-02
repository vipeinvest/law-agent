'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, X } from 'lucide-react';
import { Field, Spinner } from '@/components/ui';
import { BUILT_IN_PLACES, MAX_SITES, MAX_SITE_NAME, placeLabel, siteLocation, siteName, type Places } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';

interface Own {
  key: string;
  /** The place as it is saved, null for a new one. */
  saved: EntryLocation | null;
  name: string;
  /** whose work it is done for, by id; '' for none */
  department: string;
}
const HINTS: Record<string, string> = { office: 'im Betrieb, ohne eigenen Namen', remote: 'zählt für die Telearbeitstage im Export', field: 'bei Kunden, auf Montage' };
const fromSaved = (p: Places) => ({
  own: p.list.filter((l) => siteName(l) !== null).map((l): Own => ({ key: l, saved: l, name: siteName(l)!, department: p.departments?.[l] ?? '' })),
  common: BUILT_IN_PLACES.filter((l) => p.list.includes(l)) as string[],
  standard: p.standard as string,
  known: p.list,
});
let added = 0;

/** Where people work: the own places of the company and the three that everybody knows. */
export function PlacesForm({ places, departments }: { places: Places; departments: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [v, setV] = useState(() => fromSaved(places));
  const addButton = useRef<HTMLButtonElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const change = (next: Partial<typeof v>) => {
    setMsg(null);
    setV({ ...v, ...next });
  };
  const offered = [...v.own.filter((o) => o.name.trim()).map((o) => ({ key: o.key, label: o.name.trim() })), ...BUILT_IN_PLACES.filter((l) => v.common.includes(l)).map((l) => ({ key: l as string, label: placeLabel(l) }))];
  const standard = offered.some((o) => o.key === v.standard) ? v.standard : (offered[0]?.key ?? '');

  async function save(e: FormEvent) {
    e.preventDefault();
    const unnamed = v.own.find((o) => o.saved && !o.name.trim());
    if (unnamed) return setMsg({ ok: false, text: `Bitte „${siteName(unnamed.saved!)}“ einen Namen geben oder den Ort entfernen.` });
    if (!offered.length) return setMsg({ ok: false, text: 'Bitte mindestens einen Ort anbieten.' });
    const own = v.own.filter((o) => o.name.trim()).map((o) => ({ ...o, place: siteLocation(o.name.trim()) }));
    const placeOf = (key: string) => own.find((o) => o.key === key)?.place ?? (key as EntryLocation);
    setBusy(true);
    setMsg(null);
    const body = { known: v.known, list: offered.map((o) => placeOf(o.key)), standard: placeOf(standard), renamed: own.filter((o) => o.saved && o.saved !== o.place).map((o) => ({ from: o.saved, to: o.place })), departments: Object.fromEntries(own.filter((o) => o.department).map((o) => [o.place, o.department])) };
    const res = await fetch('/api/admin/places', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: d?.error || 'Nicht gespeichert: Keine Verbindung.' });
    setV(fromSaved(d.places));
    setMsg({ ok: true, text: 'Arbeitsorte gespeichert.' });
    router.refresh();
  }

  return (
    <form onSubmit={save} className="text-sm space-y-4">
      <p className="text-muted">Diese Orte stehen beim Stempeln und im Dienstplan zur Auswahl und erscheinen in den Nachweisen. Bestehende Buchungen behalten ihren Ort, auch wenn du ihn hier umbenennst oder entfernst.</p>
      <fieldset>
        <legend className="label">Eigene Orte</legend>
        {departments.length > 0 && <p id="pl-department" className="text-muted mb-2">Gehört ein Ort zu einer Abteilung, zählen Plan, Stunden und Kosten von dort für sie, egal wer dort arbeitet. Ihre Führungskraft sieht im Dienstplan auch, wer aus anderen Teams kommt.</p>}
        <div className={departments.length ? 'space-y-3 sm:space-y-2 max-w-2xl' : 'space-y-2 max-w-md'}>
          {v.own.map((o, i) => (
            <div key={o.key} className={departments.length ? 'flex flex-wrap sm:flex-nowrap gap-2' : 'flex gap-2'}>
              <input className="input flex-1 min-w-0" value={o.name} onChange={(e) => change({ own: v.own.map((x) => (x.key === o.key ? { ...x, name: e.target.value } : x)) })} maxLength={MAX_SITE_NAME} placeholder="z. B. Werkstatt" aria-label={`Eigener Ort ${i + 1}`} autoFocus={!o.saved} />
              {departments.length > 0 && (
                <select className="input max-sm:order-last sm:w-56" value={o.department} onChange={(e) => change({ own: v.own.map((x) => (x.key === o.key ? { ...x, department: e.target.value } : x)) })} aria-label={`Abteilung von ${o.name || `Ort ${i + 1}`}`} aria-describedby="pl-department">
                  <option value="">keine Abteilung</option>
                  {departments.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              )}
              <button type="button" className="btn-ghost btn-sm border border-line" aria-label={`${o.name || 'Ort'} entfernen`} onClick={() => {
                change({ own: v.own.filter((x) => x.key !== o.key) });
                addButton.current?.focus();
              }}>
                <X className="w-4 h-4" />
              </button>
            </div>
          ))}
          {v.own.length < MAX_SITES && (
            <button ref={addButton} type="button" className="btn-ghost btn-sm border border-line" onClick={() => change({ own: [...v.own, { key: `new-${++added}`, saved: null, name: '', department: '' }] })}>
              <Plus className="w-4 h-4" /> Ort hinzufügen
            </button>
          )}
        </div>
      </fieldset>
      <fieldset>
        <legend className="label">Allgemeine Orte</legend>
        {BUILT_IN_PLACES.map((l) => (
          <label key={l} className="flex items-center gap-3 min-h-[2.75rem]">
            <input type="checkbox" checked={v.common.includes(l)} onChange={(e) => change({ common: e.target.checked ? [...v.common, l] : v.common.filter((x) => x !== l) })} />
            <span>
              {placeLabel(l)} <span className="text-muted">({HINTS[l]})</span>
            </span>
          </label>
        ))}
      </fieldset>
      <div className="max-w-md">
        <Field label="Vorausgewählt" htmlFor="pl-standard" hint="Mit eigenen Orten gehen der Ort der heutigen Schicht und der eigene Ort der letzten Buchung vor. Gilt auch für Tablets ohne eigenen Ort.">
          <select id="pl-standard" className="input" value={standard} onChange={(e) => change({ standard: e.target.value })}>
            {offered.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <button className="btn-primary btn-sm" disabled={busy}>
        {busy ? <Spinner /> : 'Arbeitsorte speichern'}
      </button>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'text-emerald-800' : 'text-red-700'}>
          {msg.text}
        </p>
      )}
    </form>
  );
}
