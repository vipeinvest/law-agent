'use client';
import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Sheet } from '@/components/Sheet';
import { Field, Spinner } from '@/components/ui';
import type { YouthEntry } from '@/lib/youth-register';
import { whileOpen } from '@/components/after-trial';

function YouthButtonOpen({ entry }: { entry: YouthEntry }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  // until the page shows what was saved, the sheet would open with the old values
  const [loading, startLoading] = useTransition();
  return (
    <>
      <button className="btn-secondary btn-sm shrink-0" onClick={() => setOpen(true)} disabled={loading} aria-label={`${entry.name} bearbeiten`}>
        {entry.missing.length ? 'Ergänzen' : 'Bearbeiten'}
      </button>
      {open && (
        <YouthSheet
          entry={entry}
          onClose={() => setOpen(false)}
          onSaved={() => {
            setOpen(false);
            startLoading(() => router.refresh());
          }}
        />
      )}
    </>
  );
}

function YouthSheet({ entry, onClose, onSaved }: { entry: YouthEntry; onClose: () => void; onSaved: () => void }) {
  const [d, setD] = useState({ residence: entry.residence || (entry.suggested.residence ?? ''), job: entry.job || (entry.suggested.job ?? ''), guardians: entry.guardians, guardiansResidence: entry.guardiansResidence });
  // what somebody else has entered in the meantime stays
  const keys = (Object.keys(d) as Array<keyof typeof d>).filter((k) => d[k] !== entry[k]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pick = (from: typeof d) => Object.fromEntries(keys.map((k) => [k, from[k]]));
  const field = (k: keyof typeof d, max: number) => ({ id: `y-${k}`, className: 'input', value: d[k], maxLength: max, autoComplete: 'off', onChange: (e: { target: { value: string } }) => setD({ ...d, [k]: e.target.value }) });

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/youth', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: entry.id, ...pick(d), was: pick(entry) }) }).catch(() => null);
    const answer = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(answer?.error || 'Nicht gespeichert: Keine Verbindung zum Server.');
    onSaved();
  }
  return (
    <Sheet title={entry.name} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        {Object.keys(entry.suggested).length > 0 && <p className="text-sm rounded-lg bg-brand-soft px-3 py-2">Aus dem Personalfragebogen vorausgefüllt. Bitte prüfen und speichern.</p>}
        <Field label="Wohnort" htmlFor="y-residence">
          <input {...field('residence', 200)} placeholder="Straße, PLZ und Ort" />
        </Field>
        <Field label="Art der Beschäftigung" htmlFor="y-job">
          <input {...field('job', 120)} placeholder="z. B. Lehrling Einzelhandel" />
        </Field>
        <Field label="Gesetzliche Vertretung" htmlFor="y-guardians" hint="Vor- und Familienname, meist beide Eltern">
          <input {...field('guardians', 200)} />
        </Field>
        <Field label="Wohnort der gesetzlichen Vertretung" htmlFor="y-guardiansResidence">
          <input {...field('guardiansResidence', 200)} />
        </Field>
        {d.residence.trim() && d.guardiansResidence !== d.residence && (
          <button type="button" className="btn-ghost btn-sm border border-line" onClick={() => setD({ ...d, guardiansResidence: d.residence })}>
            Gleicher Wohnort wie {entry.name}
          </button>
        )}
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
      </form>
    </Sheet>
  );
}

export const YouthButton = whileOpen(YouthButtonOpen);
