'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Field, Spinner } from '@/components/ui';
import { fmtDate } from '@/lib/format';

/** Somebody who left starts again, for another season for example. */
export const ComesBack = whileOpen(ComesBackNow);
function ComesBackNow({ id, name, endDate }: { id: string; name: string; endDate: string }) {
  const router = useRouter();
  const [from, setFrom] = useState('');
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/users/return', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, from }) }).catch(() => null);
    setBusy(false);
    if (!res) return setMsg({ ok: false, text: 'Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.' });
    if (!res.ok) return setMsg({ ok: false, text: (await res.json().catch(() => ({}))).error || 'Fehler' });
    setMsg({ ok: true, text: `Eingetragen: ${name} ist ab ${fmtDate(from)} wieder dabei.` });
    router.refresh();
  }
  return (
    <form onSubmit={submit} className="space-y-2" data-testid="comes-back">
      <p className="text-sm text-muted">
        {name} ist am {fmtDate(endDate)} ausgetreten. Ab dem neuen Eintritt beginnen Urlaub und Zeitkonto bei null, der Vertrag wird übernommen und kann danach geändert werden. Die Zeit davor bleibt mit ihren Monaten erhalten.
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Kommt wieder ab" htmlFor="back-from">
          <input id="back-from" type="date" className="input" value={from} onChange={(e) => setFrom(e.target.value)} required />
        </Field>
        <button className="btn-primary" disabled={busy || !from}>
          {busy ? <Spinner /> : 'Wiedereintritt eintragen'}
        </button>
      </div>
      {msg && <p role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</p>}
    </form>
  );
}
