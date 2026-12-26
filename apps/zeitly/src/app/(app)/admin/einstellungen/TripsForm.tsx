'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { OFFICIAL, type TripRules } from '@/domain/trips';
import { parseEuro } from '@/domain/costs';

const RATES = [
  ['car', 'Auto'],
  ['motorcycle', 'Motorrad oder Moped'],
  ['bike', 'Fahrrad'],
  ['passenger', 'Je mitfahrender Person'],
] as const;
const show = (n: number) => n.toFixed(2).replace('.', ',');

/** Whether people enter trips in their own vehicle, and what a kilometre is worth. */
export function TripsForm({ rules }: { rules: TripRules }) {
  const router = useRouter();
  const [on, setOn] = useState(rules.on);
  const [code, setCode] = useState(rules.code);
  const [rates, setRates] = useState(Object.fromEntries(RATES.map(([k]) => [k, show(rules[k])])) as Record<(typeof RATES)[number][0], string>);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const values = Object.fromEntries(RATES.map(([k]) => [k, parseEuro(rates[k])])) as Record<(typeof RATES)[number][0], number | null>;
  const higher = RATES.filter(([k]) => (values[k] ?? 0) > OFFICIAL[k]);

  async function save(e: FormEvent) {
    e.preventDefault();
    // switched off, the fields are out of sight
    const kept = Object.fromEntries(RATES.map(([k]) => [k, values[k] !== null && values[k]! <= 5 ? values[k]! : rules[k]]));
    const wrong = on && RATES.find(([k]) => values[k] === null || values[k]! < 0 || values[k]! > 5);
    if (wrong) return setMsg({ ok: false, text: `Bitte bei „${wrong[1]}“ einen Betrag zwischen 0 und 5 Euro eintragen, z. B. 0,50.` });
    if (on && !values.car && !values.motorcycle && !values.bike) return setMsg({ ok: false, text: 'Bitte mindestens für ein Fahrzeug einen Betrag eintragen.' });
    setBusy(true);
    setMsg(null);
    const res = await fetch('/api/admin/trips', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ on, code, ...kept }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ ok: false, text: res ? (await res.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    setMsg({ ok: true, text: 'Gespeichert.' });
    router.refresh();
  }

  return (
    <form onSubmit={save} className="space-y-3" noValidate>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Mitarbeiter:innen tragen Fahrten mit dem eigenen Fahrzeug ein
      </label>
      <p className="text-sm text-muted">Eingetragen werden Datum, Strecke, Zweck und Kilometer. Unter „Export“ siehst du die Fahrten je Person und übernimmst das Kilometergeld in die Lohnverrechnung. Das Fahrtenbuch gibt es als Excel.</p>
      {on && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            {RATES.map(([k, label]) => (
              <Field key={k} label={label} htmlFor={`rate-${k}`} hint="€ je km">
                <input id={`rate-${k}`} className="input" inputMode="decimal" value={rates[k]} onChange={(e) => setRates({ ...rates, [k]: e.target.value })} />
              </Field>
            ))}
          </div>
          {higher.length > 0 && <p className="text-sm text-amber-800">Über dem amtlichen Kilometergeld ({higher.map(([k, label]) => `${label} ${show(OFFICIAL[k])} €`).join(', ')}): Der höhere Teil ist steuerpflichtig. Bitte mit der Lohnverrechnung klären.</p>}
          <div className="max-w-xs">
            <Field label="Lohnart" htmlFor="trip-code" hint="Nummer im Lohnprogramm, wenn es eine gibt">
              <input id="trip-code" className="input" maxLength={20} value={code} onChange={(e) => setCode(e.target.value)} />
            </Field>
          </div>
          <p className="text-xs text-muted">Ein Fahrzeug mit 0 € kann nicht gewählt werden. Neue Sätze gelten für alle Fahrten, die noch nicht übernommen sind.</p>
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
