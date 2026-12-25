'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';

/** Whether the app itself writes to people who have days or months open. */
export function RemindForm({ on }: { on: boolean }) {
  const router = useRouter();
  const [checked, setChecked] = useState(on);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(value: boolean) {
    setBusy(true);
    setChecked(value);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ autoRemind: value }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) {
      setChecked(!value);
      return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    }
    setMsg({ ok: true, text: value ? 'Eingeschaltet.' : 'Ausgeschaltet.' });
    router.refresh();
  }

  return (
    <div className="space-y-2">
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={checked} aria-disabled={busy} onChange={(e) => !busy && save(e.target.checked)} />
        <span>
          <span className="font-medium">Per E-Mail an offene Zeiten erinnern</span>
          <span className="block text-muted">
            Wer aus der Woche davor noch Tage ohne Zeiten hat oder den Vormonat nicht eingereicht hat, bekommt am ersten Arbeitstag der Woche und des Monats in der Früh eine E-Mail mit den offenen Tagen. An freien Tagen, im Urlaub und im Krankenstand kommt nichts, die E-Mail geht dann am ersten Tag danach hinaus. Wer noch nicht eingeladen ist, bekommt keine. Nach dem Einschalten geht die erste am nächsten Arbeitstag weg.
          </span>
        </span>
      </label>
      <p role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>{msg?.text}</p>
    </div>
  );
}
