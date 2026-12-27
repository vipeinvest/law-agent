'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { DEFAULT_OVERTIME, type OvertimeRules } from '@/domain/settlement';

/** What happens to overtime at the end of each month. */
export function OvertimeForm({ rules, thisMonth }: { rules: OvertimeRules | null; thisMonth: string }) {
  const router = useRouter();
  const [on, setOn] = useState(!!rules);
  const [v, setV] = useState<OvertimeRules>(rules ?? { ...DEFAULT_OVERTIME, from: thisMonth });
  const [percent, setPercent] = useState({ percent50: String(v.percent50), percent100: String(v.percent100) });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const keeps = v.overtime === 'time' || v.extra === 'time';

  async function save() {
    const [percent50, percent100] = [percent.percent50, percent.percent100].map((x) => Number(x.replace(',', '.').replace('%', '').trim() || NaN));
    if (on && !/^\d{4}-\d{2}$/.test(v.from)) return setMsg({ ok: false, text: 'Bitte angeben, ab welchem Monat das gilt, z. B. 2027-01.' });
    if (on && ![percent50, percent100].every((n) => n >= 0 && n <= 200)) return setMsg({ ok: false, text: 'Bitte die Zuschläge in Prozent angeben, z. B. 50.' });
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ overtimeAccount: on ? { ...v, percent50, percent100 } : null }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <div className="space-y-4">
      <div className="max-w-md">
        <Field label="Überstunden am Monatsende" htmlFor="ot-on">
          <select id="ot-on" className="input" value={on ? 'on' : 'off'} onChange={(e) => setOn(e.target.value === 'on')}>
            <option value="off">Melden und am Zeitkonto lassen</option>
            <option value="on">Monatlich abrechnen</option>
          </select>
        </Field>
      </div>
      {!on ? (
        <p className="text-sm text-muted">Die Lohnverrechnung bekommt die Überstunden, und dieselben Stunden bleiben am Zeitkonto stehen. Werden sie ausbezahlt, musst du sie dort selbst abziehen, sonst zählen sie doppelt.</p>
      ) : (
        <>
          <p className="text-sm text-muted">Jede Überstunde wird entweder ausbezahlt und verlässt das Zeitkonto, oder sie bleibt als Zeit stehen und geht nicht an die Lohnverrechnung. Das passiert von selbst nach dieser Regel. Für einzelne Personen stellst du in den Stammdaten etwas anderes ein, für einzelne Monate bei der Freigabe.</p>
          <div className="grid sm:grid-cols-2 gap-3 items-start">
            <Field label="Gilt ab" htmlFor="ot-from" hint="Für diesen und spätere Monate, die noch nicht freigegeben sind. Was vorher am Zeitkonto steht, bleibt stehen. Ist etwas davon schon ausbezahlt, zieh es bei der Person mit einer Korrektur ab.">
              <input id="ot-from" type="month" className="input" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} />
            </Field>
            <div className="space-y-3">
              <Field label="Überstunden" htmlFor="ot-rule">
                <select id="ot-rule" className="input" value={v.overtime} onChange={(e) => setV({ ...v, overtime: e.target.value as 'pay' })}>
                  <option value="pay">Auszahlen</option>
                  <option value="time">Als Zeit gutschreiben</option>
                </select>
              </Field>
              <Field label="Mehrarbeit (Teilzeit, oder bis 40 Stunden)" htmlFor="ot-extra">
                <select id="ot-extra" className="input" value={v.extra} onChange={(e) => setV({ ...v, extra: e.target.value as 'pay' })}>
                  <option value="time">Als Zeit gutschreiben (1:1)</option>
                  <option value="pay">Auszahlen</option>
                </select>
              </Field>
            </div>
          </div>
          {keeps && (
            <div className="grid sm:grid-cols-3 gap-3 items-start">
              <Field label="Zuschlag, wenn Überstunden Zeit bleiben" htmlFor="ot-bonus">
                <select id="ot-bonus" className="input" value={v.surcharge} onChange={(e) => setV({ ...v, surcharge: e.target.value as 'time' })}>
                  <option value="time">Auch als Zeit</option>
                  <option value="pay">Auszahlen</option>
                </select>
              </Field>
              {v.surcharge === 'time' &&
                (['percent50', 'percent100'] as const).map((k) => (
                  <Field key={k} label={k === 'percent50' ? 'Für 50-%-Stunden (%)' : 'Für 100-%-Stunden (%)'} htmlFor={`ot-${k}`} hint={k === 'percent50' ? '50: Aus 1 h werden 1:30 h.' : '100: Aus 1 h werden 2 h.'}>
                    <input id={`ot-${k}`} className="input" inputMode="decimal" value={percent[k]} onChange={(e) => setPercent({ ...percent, [k]: e.target.value })} />
                  </Field>
                ))}
            </div>
          )}
          <p className="text-sm text-muted">All-in: Überstunden gelten als mit dem Gehalt abgegolten, sie werden weder ausbezahlt noch gutgeschrieben. Gleitzeit: Als Überstunden zählen nur Stunden über 10 am Tag oder 50 in der Woche, der Rest bleibt Guthaben der Periode. Längere Tage laut Vertrag oder nach einem Dienstplan im Rahmen der Wochenstunden (bis 9 Stunden, bei höchstens vier Arbeitstagen bis 10) sind keine Überstunden. Zeitausgleich statt Geld braucht eine Vereinbarung oder den Kollektivvertrag (§ 10 AZG); bitte prüfe die Zuschläge deines Kollektivvertrags.</p>
        </>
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
