'use client';
import { useState } from 'react';
import { Field, Spinner } from '@/components/ui';
import { usePlaces } from '@/components/places';
import { Sheet } from '@/components/Sheet';
import { placeLabel } from '@/lib/format';

/** `null`: is to be emptied. What is left out stays as it is. */
export interface ShiftChange {
  start?: string;
  end?: string;
  breakMinutes?: number;
  location?: string;
  projectId?: string | null;
  note?: string | null;
}

/** One change for several shifts; fields that stay empty change nothing. */
export function ChangeShifts({ count, projects, busy, error, onSave, onClose }: { count: number; projects: Array<{ id: string; code: string }>; busy: boolean; error: string | null; onSave: (change: ShiftChange) => void; onClose: () => void }) {
  const places = usePlaces();
  const [f, setF] = useState({ start: '', end: '', pause: '', location: '', project: '', note: '' });
  const [empty, setEmpty] = useState(false);
  const set = (more: Partial<typeof f>) => {
    setF({ ...f, ...more });
    setEmpty(false);
  };
  function submit() {
    const change: ShiftChange = {
      ...(f.start && { start: f.start }),
      ...(f.end && { end: f.end }),
      ...(f.pause.trim() && { breakMinutes: Number(f.pause) }),
      ...(f.location && { location: f.location }),
      ...(f.project && { projectId: f.project === 'none' ? null : f.project }),
      ...(f.note.trim() && { note: f.note.trim() }),
    };
    if (!Object.keys(change).length) return setEmpty(true);
    onSave(change);
  }
  return (
    <Sheet title={count === 1 ? 'Eine Schicht ändern' : `${count} Schichten ändern`} subtitle="Was leer bleibt, ändert sich nicht." onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
          <Field label="Beginn" htmlFor="cs-start">
            <input id="cs-start" type="time" className="input" value={f.start} onChange={(e) => set({ start: e.target.value })} />
          </Field>
          <Field label="Ende" htmlFor="cs-end">
            <input id="cs-end" type="time" className="input" value={f.end} onChange={(e) => set({ end: e.target.value })} />
          </Field>
          <Field label="Pause (min)" htmlFor="cs-break">
            <input id="cs-break" type="number" min={0} max={600} className="input" value={f.pause} onChange={(e) => set({ pause: e.target.value })} />
          </Field>
          <Field label="Ort" htmlFor="cs-place">
            <select id="cs-place" className="input" value={f.location} onChange={(e) => set({ location: e.target.value })}>
              <option value="">unverändert</option>
              {places.list.map((l) => (
                <option key={l} value={l}>
                  {placeLabel(l)}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Projekt" htmlFor="cs-project">
            <select id="cs-project" className="input" value={f.project} onChange={(e) => set({ project: e.target.value })}>
              <option value="">unverändert</option>
              <option value="none">kein Projekt</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.code}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Notiz" htmlFor="cs-note">
          <input id="cs-note" className="input" maxLength={300} value={f.note} onChange={(e) => set({ note: e.target.value })} placeholder="unverändert" />
        </Field>
        {(empty || error) && (
          <p role="alert" className="text-sm text-red-700">
            {empty ? 'Bitte angeben, was sich ändern soll.' : error}
          </p>
        )}
        <p className="text-xs text-muted">Entweder werden alle gewählten Schichten geändert oder keine. Die Leute sehen Änderungen erst, wenn die Woche veröffentlicht wird.</p>
        <button className="btn-primary w-full" disabled={busy}>
          {busy ? <Spinner /> : 'Ändern'}
        </button>
      </form>
    </Sheet>
  );
}
