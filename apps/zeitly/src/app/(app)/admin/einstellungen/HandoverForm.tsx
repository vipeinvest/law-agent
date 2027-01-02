'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

const CHOICES = [
  ['off', 'Nicht möglich'],
  ['manager', 'Wunsch geht an die Führungskraft'],
  ['team', 'Passende Kolleg:innen werden gleich gefragt'],
] as const;

const EXPLAINED: Record<string, string> = {
  off: 'In der App gibt es „Schicht abgeben“ und „Schicht tauschen“ nicht. Offene Wünsche und die Anfragen dazu enden.',
  manager: 'Die Führungskraft bekommt eine E-Mail und sieht den Wunsch auf der Teamseite. Sie findet Ersatz oder lehnt ab.',
  team: 'Zusätzlich gehen Anfragen an bis zu 15 Kolleg:innen derselben Führungskraft und Abteilung hinaus. Wer keine Führungskraft eingetragen hat, fragt andere ohne Führungskraft. Gefragt wird nur, wer an dem Tag Zeit hat, in der Woche nicht abwesend ist, die Grenzen des Arbeitszeitgesetzes einhält und innerhalb der Vertragsstunden bleibt (Feiertage zählen mit). Wer zuerst zusagt, bekommt die Schicht ohne weitere Freigabe, die Führungskraft erfährt es per E-Mail. Braucht eine Schicht eine Qualifikation, trag sie im Dienstplan bei der Schicht ein: Dann werden nur Leute gefragt, die sie haben. Sonst prüft Fairhours das nicht.',
};

/** Whether employees can say that they would like to give away a shift. */
export function HandoverForm({ mode }: { mode: string }) {
  const router = useRouter();
  const [value, setValue] = useState(mode);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ shiftHandover: value }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <div className="space-y-3">
      <div className="max-w-sm">
        <Field label="Wenn jemand eine eigene Schicht abgeben möchte" htmlFor="handover">
          <select id="handover" className="input" value={value} onChange={(e) => setValue(e.target.value)}>
            {CHOICES.map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <p className="text-sm text-muted">{EXPLAINED[value]}</p>
      {value !== 'off' && (
        <p className="text-sm text-muted">
          Sehen Mitarbeiter:innen den Dienstplan des Teams (siehe oben), können sie auch Schichten tauschen: Sie fragen jemanden mit derselben Führungskraft und Abteilung. {value === 'team' ? 'Sagt die Person zu, ist sofort getauscht, wenn nichts dagegenspricht. Gibt es etwas zu beachten, gibt die Führungskraft den Tausch auf der Teamseite frei.' : 'Sagt die Person zu, gibt die Führungskraft den Tausch auf der Teamseite frei.'}
        </p>
      )}
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" onClick={save} disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>{msg?.text}</span>
      </div>
    </div>
  );
}
