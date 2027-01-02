'use client';
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { TRADES } from '@/domain/allowances';
import { parseAmount } from '@/domain/pay-items';
import type { Trade } from '@/lib/trade';

const CHOICES: Array<[Trade, string]> = [['Handel', 'Handel'], ['Gastgewerbe', 'Gastronomie oder Hotel'], ['Bäckerei', 'Bäckerei'], ['Bau', 'Bau'], ['Pflege', 'Pflege und Betreuung'], ['Transport', 'Transport'], ['Tankstelle', 'Tankstelle'], ['Metall', 'Metall und Produktion'], ['Landwirtschaft', 'Landwirtschaft, Weinbau, Gärtnerei'], ['andere', 'andere Branche']];

/** Trades that are usually open on weekends, too. */
const OPEN: Trade[] = ['Gastgewerbe', 'Pflege', 'Tankstelle', 'Bäckerei'];

/** The trade sets up the allowances that its collective agreement usually has. `own`: those that are there already, nothing is added to them; `upTo40`: nobody has said yet when overtime begins. */
export function TradeForm({ own, upTo40, weekOpen, weekdays }: { /** The registration said Monday to Friday. */ weekdays: boolean; own: number; upTo40: boolean; /** The week is still the suggested one. */ weekOpen: boolean }) {
  const router = useRouter();
  const [trade, setTrade] = useState<Trade | null>(null);
  const [amount, setAmount] = useState('');
  const [weekend, setWeekend] = useState(true);
  const askWeekend = weekdays && !!trade && OPEN.includes(trade);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [noPlace, setNoPlace] = useState(false);
  async function save(e: FormEvent) {
    e.preventDefault();
    if (!trade) return setError('Bitte eine Branche wählen.');
    const field = own === 0 && (trade === 'Gastgewerbe' ? 'night' : trade === 'Transport' ? 'daily' : null);
    const euro = field && amount.trim() ? parseAmount(amount) : undefined;
    if (euro !== undefined && !(euro && euro <= 1000)) return setError('Bitte den Betrag in Euro angeben, z. B. 28,50, oder das Feld leer lassen.');
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/trade', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ trade, ...(askWeekend && { weekend }), ...(field && euro && { [field]: euro }) }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    if (!res.ok) return setError((await res.json().catch(() => null))?.error || 'Nicht gespeichert.');
    if ((await res.json().catch(() => null))?.noPlace) return setNoPlace(true);
    router.refresh();
  }
  if (noPlace)
    return (
      <p role="status" className="mt-3 text-sm">
        Gespeichert. Das Taggeld fehlt noch, weil keiner eurer Arbeitsorte nach „unterwegs“ klingt. Leg es unter{' '}
        <Link href="/admin/export?zulagen=1" className="underline font-medium">
          Export
        </Link>{' '}
        an und wähle dort den Ort, an dem es zählt.
      </p>
    );
  return (
    <form onSubmit={save} className="mt-3 max-w-md space-y-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label="Branche">
        {CHOICES.map(([value, label]) => (
          <button key={value} type="button" aria-pressed={trade === value} className={`btn btn-sm border ${trade === value ? 'border-brand bg-brand-soft text-brand' : 'btn-ghost border-line'}`} onClick={() => { setTrade(value); setAmount(''); setError(null); }}>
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
      {trade === 'Tankstelle' && (
        <p className="text-sm">
          {weekOpen && 'Überstunden beginnen nach dem Kollektivvertrag erst nach 40 Stunden, nicht nach 38,5. '}
          {own === 0 && 'Für Sonntage, Feiertage und Stationen mit mehr als 80 m² Verkaufsfläche gelten eigene Zuschläge. Schau in euren Kollektivvertrag und leg sie danach unter „Export“ an.'}
        </p>
      )}
      {trade === 'Landwirtschaft' && (
        <p className="text-sm">
          Statt des Arbeitszeitgesetzes gilt das Landarbeitsgesetz: höchstens 11 Stunden am Tag und 52 in der Woche, in Arbeitsspitzen wie der Ernte 12 und 60. {weekOpen && 'Die normale Woche hat 40 Stunden statt 38,5. '}Wann bei euch Arbeitsspitzen sind, trägst du danach unter „Einstellungen“ bei den Arbeitszeitregeln ein.
        </p>
      )}
      {trade === 'Gastgewerbe' && own === 0 && (
        <Field label="Nachtarbeitszuschlag für eine ganze Nacht (€)" htmlFor="trade-night" hint="Steht im Kollektivvertrag. Für kürzere Nächte rechnet Fairhours den Anteil aus. Leer lassen, wenn bei euch niemand nach Mitternacht arbeitet.">
          <input id="trade-night" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="28,50" autoComplete="off" />
        </Field>
      )}
      {trade === 'Transport' && (
        <p className="text-sm">
          {weekOpen && 'Die normale Woche hat nach dem Kollektivvertrag 40 Stunden statt 38,5. '}Als Arbeitsort steht „Außendienst“ zuerst. Wer im Büro oder Lager arbeitet, wählt den Ort beim Stempeln, denn das Taggeld zählt nur unterwegs. Für Lenker:innen von Fahrzeugen über 3,5 t oder Bussen gelten eigene Ruhezeiten, sobald du es bei ihnen unter „Stammdaten“ ankreuzt.
        </p>
      )}
      {trade === 'Transport' && own === 0 && (
        <Field label="Taggeld für einen ganzen Tag (€)" htmlFor="trade-daily" hint="Steht in der Lohnordnung. Bei mehr als 3 Stunden unterwegs rechnet Fairhours für jede angefangene Stunde ein Zwölftel. Leer lassen, wenn ihr keines zahlt.">
          <input id="trade-daily" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="27,60" autoComplete="off" />
        </Field>
      )}
      {askWeekend && (
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={weekend} onChange={(e) => setWeekend(e.target.checked)} />
          <span>
            Bei uns wird auch am Wochenende gearbeitet
            <span className="block text-xs text-muted">Neue Leute arbeiten dann an wechselnden Tagen nach Dienstplan statt von Montag bis Freitag.</span>
          </span>
        </label>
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
