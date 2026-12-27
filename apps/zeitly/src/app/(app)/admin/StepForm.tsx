'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

export interface StepField {
  name: 'legalName' | 'address' | 'payrollEmail';
  label: string;
  value: string;
  type?: 'email';
}

/** The one or two entries of a first step, filled in where it stands instead of on the long page of settings. */
export function StepForm({ fields }: { fields: StepField[] }) {
  const router = useRouter();
  const [v, setV] = useState(() => Object.fromEntries(fields.map((f) => [f.name, f.value])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(Object.fromEntries(Object.entries(v).map(([k, x]) => [k, x.trim()]))) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    if (!res.ok) return setError((await res.json().catch(() => null))?.error || 'Nicht gespeichert.');
    router.refresh();
  }
  return (
    <form onSubmit={save} className="mt-3 max-w-md space-y-3">
      {fields.map((f) => (
        <Field key={f.name} label={f.label} htmlFor={`step-${f.name}`}>
          <input id={`step-${f.name}`} className="input" type={f.type ?? 'text'} required value={v[f.name]} onChange={(e) => setV({ ...v, [f.name]: e.target.value })} maxLength={200} />
        </Field>
      ))}
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <button className="btn-primary btn-sm" disabled={busy}>
        {busy ? <Spinner /> : 'Speichern'}
      </button>
    </form>
  );
}
