'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { TRADES } from '@/domain/allowances';
import { parseAmount } from '@/domain/pay-items';
import type { Trade } from '@/lib/trade';

const CHOICES: Array<[Trade, string]> = [['Handel', 'Handel'], ['Gastgewerbe', 'Gastronomie oder Hotel'], ['Bäckerei', 'Bäckerei'], ['Bau', 'Bau'], ['Pflege', 'Pflege und Betreuung'], ['andere', 'andere Branche']];

/** The trade sets up the allowances that its collective agreement usually has. `own`: those that are there already, nothing is added to them; `upTo40`: nobody has said yet when overtime begins. */
export function TradeForm({ own, upTo40, weekOpen }: { own: number; upTo40: boolean; /** The week is still the suggested one. */ weekOpen: boolean }) {
  const router = useRouter();
  const [trade, setTrade] = useState<Trade | null>(null);
  const [night, setNight] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!trade) return setError('Bitte eine Branche wählen.');
    const asked = trade === 'Gastgewerbe' && own === 0 && !!night.trim();
    const amount = asked ? parseAmount(night) : null;
    if (asked && !(amount && amount <= 1000)) return setError('Bitte den Betrag in Euro angeben, z. B. 28,50, oder das Feld leer lassen.');
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/trade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trade, night: amount }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    if (!res.ok) return setError((await res.json().catch(() => null))?.error || 'Nicht gespeichert.');
    router.refresh();
  }
  return (
    <form onSubmit={save} className="mt-3 max-w-md space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Branche">
        {CHOICES.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={trade === value} className={`btn btn-sm border ${trade === value ? 'border-brand bg-brand-soft text-brand' : 'btn-ghost border-line'}`} onClick={() => { setTrade(value); setError(null); }}>
            {label}
          </button>
        ))}
      </div>
      {trade && TRADES[trade] && (
        <p className="text-sm">
          {own ? 'Ihr habt schon eigene Zulagen, es kommt keine dazu.' : `Gezählt wird: ${TRADES[trade].map((r) => r.label).join(', ')}.`} {trade === 'Handel' && upTo40 && 'Bei 38,5 Wochenstunden sind die Stunden bis 40 Mehrarbeit ohne Zuschlag, Überstunden beginnen danach. '}{trade === 'Handel' && 'Der Dienstplan achtet darauf, dass nach einem Samstag mit Arbeit nach 13 Uhr der nächste Samstag frei ist. '}<span className="text-muted">Vergleiche das bitte mit eurem Kollektivvertrag.</span>
        </p>
      )}
      {trade === 'Bau' && <p className="text-sm">Fallen Stunden wegen Regen, Frost oder Hitze aus, trägst du sie einmal für die ganze Partie ein. Die Lohnverrechnung bekommt sie eigens, und für die BUAK gibt es eine Liste.{weekOpen && ' Die normale Woche hat nach dem Kollektivvertrag 39 Stunden statt 38,5.'} Als Arbeitsort steht „Außendienst“ zuerst, dort zählt das Taggeld.</p>}
      {trade === 'Pflege' && (
        <p className="text-sm">
          {weekOpen && 'Die normale Woche hat nach dem Kollektivvertrag der Sozialwirtschaft 37 Stunden statt 38,5. '}
          {own === 0 && 'In der Nacht auf einen Sonntag oder Feiertag zählt nur der Zuschlag für die Nacht. '}Gibt es bei euch eine Zulage für geteilte Dienste oder eine Pauschale je Nachtdienst, legst du sie unter „Export“ an.
        </p>
      )}
      {trade === 'Gastgewerbe' && own === 0 && (
        <Field label="Nachtarbeitszuschlag für eine ganze Nacht (€)" htmlFor="trade-night" hint="Steht im Kollektivvertrag. Für kürzere Nächte rechnet Fairhours den Anteil aus. Leer lassen, wenn bei euch niemand nach Mitternacht arbeitet.">
          <input id="trade-night" className="input" inputMode="decimal" value={night} onChange={(e) => setNight(e.target.value)} placeholder="28,50" autoComplete="off" />
        </Field>
      )}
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
