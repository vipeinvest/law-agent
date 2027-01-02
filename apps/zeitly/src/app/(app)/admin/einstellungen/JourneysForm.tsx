'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { parseEuro } from '@/domain/costs';
import { USUAL, type JourneyRules } from '@/domain/journeys';

const RATES = [
  ['day', 'Taggeld', '€ für einen vollen Tag'],
  ['meal', 'Abzug je Essen', '€ je bezahltem Mittag- oder Abendessen'],
  ['night', 'Nächtigungsgeld', '€ je Nacht ohne Rechnung, 0 = keine Pauschale'],
] as const;
type Rate = (typeof RATES)[number][0];
const show = (n: number) => n.toFixed(2).replace('.', ',');

/** Whether people enter business journeys, and what a day and a night are worth. */
export function JourneysForm({ rules }: { rules: JourneyRules }) {
  const router = useRouter();
  const [on, setOn] = useState(rules.on);
  const [rates, setRates] = useState(Object.fromEntries(RATES.map(([k]) => [k, show(rules[k])])) as Record<Rate, string>);
  const [rest, setRest] = useState({ minHours: rules.minHours, by: rules.by, dayCode: rules.dayCode, nightCode: rules.nightCode });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const values = Object.fromEntries(RATES.map(([k]) => [k, parseEuro(rates[k])])) as Record<Rate, number | null>;
  const valid = (k: Rate) => values[k] !== null && values[k]! <= 500;
  const higher = (values.day ?? 0) > USUAL.day || (values.night ?? 0) > USUAL.night || (values.meal ?? USUAL.meal) < USUAL.meal || rest.minHours < USUAL.minHours;

  async function save(e: FormEvent) {
    e.preventDefault();
    const wrong = on && RATES.find(([k]) => !valid(k));
    if (wrong) return setMsg({ ok: false, text: `Bitte bei „${wrong[1]}“ einen Betrag zwischen 0 und 500 Euro eintragen, z. B. ${show(USUAL[wrong[0]])}.` });
    if (on && !values.day && !values.night) return setMsg({ ok: false, text: 'Bitte beim Taggeld oder beim Nächtigungsgeld einen Betrag eintragen.' });
    setBusy(true);
    setMsg(null);
    // switched off, the fields are out of sight
    const kept = Object.fromEntries(RATES.map(([k]) => [k, valid(k) ? values[k] : rules[k]]));
    const res = await fetch('/api/admin/journeys', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on, ...rest, ...kept }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <form onSubmit={save} className="space-y-3" noValidate>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Mitarbeiter:innen tragen Dienstreisen für das Taggeld ein
      </label>
      <p className="text-sm text-muted">Eingetragen werden Abreise, Rückkehr, Ziel, Zweck, Nächte und bezahlte Essen. Fairhours rechnet Taggeld und Nächtigungsgeld aus, unter „Export“ übernimmst du beides in die Lohnverrechnung.</p>
      {on && (
        <>
          <div className="grid sm:grid-cols-3 gap-3">
            {RATES.map(([k, label, hint]) => (
              <Field key={k} label={label} htmlFor={`journey-${k}`} hint={hint}>
                <input id={`journey-${k}`} className="input" inputMode="decimal" value={rates[k]} onChange={(e) => setRates({ ...rates, [k]: e.target.value })} />
              </Field>
            ))}
          </div>
          <div className="grid sm:grid-cols-2 gap-3">
            <Field label="Taggeld gibt es" htmlFor="journey-min" hint="Dann zählt jede angefangene Stunde ein Zwölftel, höchstens zwölf am Tag.">
              <select id="journey-min" className="input" value={rest.minHours} onChange={(e) => setRest({ ...rest, minHours: Number(e.target.value) })}>
                {Array.from({ length: 13 }, (_, n) => (
                  <option key={n} value={n}>
                    {n ? `wenn die Reise länger als ${n} h dauert` : 'ab der ersten Stunde'}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Ein neuer Tag beginnt" htmlFor="journey-by" hint="Was gilt, steht im Kollektivvertrag oder in eurer Regelung.">
              <select id="journey-by" className="input" value={rest.by} onChange={(e) => setRest({ ...rest, by: e.target.value as JourneyRules['by'] })}>
                <option value="date">um Mitternacht (Kalendertag)</option>
                <option value="hours">24 Stunden nach der Abreise</option>
              </select>
            </Field>
            <Field label="Lohnart Taggeld" htmlFor="journey-day-code" hint="Nummer im Lohnprogramm, wenn es eine gibt">
              <input id="journey-day-code" className="input" maxLength={20} value={rest.dayCode} onChange={(e) => setRest({ ...rest, dayCode: e.target.value })} />
            </Field>
            <Field label="Lohnart Nächtigungsgeld" htmlFor="journey-night-code">
              <input id="journey-night-code" className="input" maxLength={20} value={rest.nightCode} onChange={(e) => setRest({ ...rest, nightCode: e.target.value })} />
            </Field>
          </div>
          {higher && <p className="text-sm text-amber-800">Das ist mehr als üblicherweise steuerfrei ist (30 € am Tag, 15 € Abzug je Essen, 17 € je Nacht, erst ab mehr als 3 Stunden). Bitte mit der Lohnverrechnung klären.</p>}
          <p className="text-xs text-muted">Wie viel zusteht, regelt der Kollektivvertrag. Ob ein Einsatzort nach längerer Zeit als normale Arbeitsstätte gilt und das Taggeld dann steuerpflichtig wird, prüft Fairhours nicht. Für das Ausland trägt das Büro den Betrag je Dienstreise ein. Neue Sätze gelten für alle Dienstreisen, die noch nicht übernommen sind.</p>
        </>
      )}
      <div className="flex items-center gap-3">
        <button className="btn-primary btn-sm" disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span role="status" className={`text-sm ${msg?.ok === false ? 'text-red-700' : 'text-emerald-700'}`}>{msg?.text}</span>
      </div>
    </form>
  );
}
