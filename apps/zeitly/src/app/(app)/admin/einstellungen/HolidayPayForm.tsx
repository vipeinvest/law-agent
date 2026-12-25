'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';

/** Whether work on public holidays is paid or stays in the time account. */
export function HolidayPayForm({ since, thisMonth }: { since: string | null; thisMonth: string }) {
  const router = useRouter();
  const [on, setOn] = useState(!!since);
  const [from, setFrom] = useState(since ?? thisMonth);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function save() {
    if (on && !/^20\d{2}-(0[1-9]|1[0-2])$/.test(from)) return setMsg({ ok: false, text: 'Bitte angeben, ab welchem Monat das gilt, z. B. 2027-01.' });
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ holidayPayFrom: on ? from : null }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="grid sm:grid-cols-2 gap-3 items-start">
        <Field label="Gearbeitete Stunden an Feiertagen" htmlFor="hp-on">
          <select id="hp-on" className="input" value={on ? 'on' : 'off'} onChange={(e) => setOn(e.target.value === 'on')}>
            <option value="off">Am Zeitkonto gutschreiben</option>
            <option value="on">Auszahlen</option>
          </select>
        </Field>
        {on && (
          <Field label="Gilt ab" htmlFor="hp-from" hint="Für diesen und spätere Monate, die noch nicht freigegeben sind.">
            <input id="hp-from" type="month" className="input" value={from} onChange={(e) => setFrom(e.target.value)} />
          </Field>
        )}
      </div>
      {on ? (
        <>
          <p className="text-sm text-muted">Arbeitet jemand an einem gesetzlichen Feiertag, der sonst ein bezahlter freier Tag gewesen wäre, bekommt die Lohnverrechnung diese Stunden als „Feiertagsarbeitsentgelt“ (§ 9 Abs 5 ARG), zusätzlich zum bezahlten Feiertag. Am Zeitkonto stehen sie dann nicht. Für einzelne Personen stellst du in den Stammdaten etwas anderes ein.</p>
          <p className="text-sm text-muted">Höchstens zählt das Tagessoll, was darüber hinausgeht, bleibt Zeit, Mehrarbeit oder Überstunde. Dasselbe gilt für Feiertage, an denen die Person laut Vertrag frei gehabt hätte, für Feiertage an einem Sonntag und für freie Tage, die nur im Betrieb gelten. Bei All-in bleibt die Zeit am Konto, solange bei der Person nichts anderes steht. Bitte prüfe, was dein Kollektivvertrag vorsieht.</p>
        </>
      ) : (
        <p className="text-sm text-muted">Der Feiertag wird bezahlt, und die gearbeiteten Stunden kommen als Guthaben aufs Zeitkonto. Zeitausgleich statt Geld braucht eine Vereinbarung mit der Person, und dabei muss mindestens ein Kalendertag oder 36 Stunden frei sein (§ 7 Abs 6 ARG).</p>
      )}
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" onClick={save} disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>
          {msg?.text}
        </span>
      </div>
    </div>
  );
}
