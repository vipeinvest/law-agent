'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import type { OvertimeRules } from '@/domain/settlement';

const CHOICES: Array<['pay' | 'time' | 'keep', string, string]> = [
  ['pay', 'Auszahlen', 'Die Stunden gehen an die Lohnverrechnung und stehen nicht mehr am Zeitkonto.'],
  ['time', 'Als Zeitausgleich gutschreiben', 'Die Stunden bleiben samt Zuschlag am Zeitkonto.'],
  ['keep', 'Nur melden', 'Die Lohnverrechnung bekommt die Stunden, am Zeitkonto bleiben sie trotzdem stehen.'],
];

/** What happens to overtime at the end of the month, asked once; the details are in the settings. */
export function OvertimeStep({ rules }: { rules: OvertimeRules }) {
  const router = useRouter();
  const [choice, setChoice] = useState<'pay' | 'time' | 'keep'>(rules.overtime);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ overtimeAccount: choice === 'keep' ? null : { ...rules, overtime: choice } }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    if (!res.ok) return setError((await res.json().catch(() => null))?.error || 'Nicht gespeichert.');
    router.refresh();
  }
  return (
    <form onSubmit={save} className="mt-3 max-w-md space-y-3">
      <fieldset className="space-y-2">
        <legend className="sr-only">Was passiert mit Überstunden?</legend>
        {CHOICES.map(([value, label, hint]) => (
          <div key={value} className="flex items-start gap-2 text-sm">
            <input id={`overtime-${value}`} type="radio" name="overtime" className="mt-1" checked={choice === value} onChange={() => setChoice(value)} aria-describedby={`overtime-${value}-hint`} />
            <div>
              <label htmlFor={`overtime-${value}`} className="font-medium">
                {label}
              </label>
              <p id={`overtime-${value}-hint`} className="text-muted">
                {hint}
              </p>
            </div>
          </div>
        ))}
      </fieldset>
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
