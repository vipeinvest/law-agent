'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

const CHOICES: Array<[string, string]> = [
  ['', 'Von Hand beenden'],
  ['0', 'Am Tag nach dem letzten Arbeitstag'],
  ['30', '30 Tage nach dem letzten Arbeitstag'],
  ['90', '90 Tage nach dem letzten Arbeitstag'],
  ['180', '180 Tage nach dem letzten Arbeitstag'],
];

/** When the access of people who left ends by itself. */
export function AccessForm({ days }: { days: number | null }) {
  const router = useRouter();
  const [value, setValue] = useState(days === null ? '' : String(days));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const choices = CHOICES.some(([v]) => v === value) ? CHOICES : [...CHOICES, [value, `${value} Tage nach dem letzten Arbeitstag`] as [string, string]];

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accessAfterLeaving: value === '' ? null : Number(value) }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="max-w-sm">
        <Field label="Zugang beenden" htmlFor="access-days">
          <select id="access-days" className="input" value={value} onChange={(e) => setValue(e.target.value)}>
            {choices.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="text-sm text-muted">
        Bis dahin kann die Person den letzten Monat bestätigen und ihre Dokumente herunterladen, etwa den letzten Lohnzettel. Danach kann sie sich nicht mehr anmelden, alle Aufzeichnungen bleiben. Gilt auch für Personen, die schon ausgetreten sind. Den Zugang von Inhaber:innen beendet Fairhours nie von selbst.
      </p>
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" onClick={save} disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        {msg && <span role="status" className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</span>}
      </div>
    </div>
  );
}
