'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

const CHOICES = [
  ['off', 'Nur die eigenen Schichten'],
  ['department', 'Auch die Schichten der eigenen Abteilung'],
  ['all', 'Die Schichten des ganzen Betriebs'],
] as const;

/** Whose shifts employees see in the app. */
export function TeamRosterForm({ scope }: { scope: string }) {
  const router = useRouter();
  const [value, setValue] = useState(scope);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ teamRoster: value }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="max-w-sm">
        <Field label="Mitarbeiter:innen sehen" htmlFor="team-roster">
          <select id="team-roster" className="input" value={value} onChange={(e) => setValue(e.target.value)}>
            {CHOICES.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="text-sm text-muted">Zu sehen sind Name, Zeit und Ort der veröffentlichten Schichten ab dieser Woche, unter „Woche“ in der App. Wer abwesend ist, steht nicht im Plan, der Grund wird nicht gezeigt. Wer keine Abteilung hat, sieht bei „Abteilung“ nur andere ohne Abteilung.</p>
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" onClick={save} disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>{msg?.text}</span>
      </div>
    </div>
  );
}
