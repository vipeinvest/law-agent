'use client';
import { useRef, useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Calculator, Copy, Plus, X } from 'lucide-react';
import { Sheet } from '@/components/Sheet';
import { Card, Field, Spinner } from '@/components/ui';
import { fmtAmount, JOURNEY_ITEMS, parseAmount, PAY_UNITS, type PayUnit } from '@/domain/pay-items';
import { fmtMonth } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { PayItem } from '@/lib/pay-items';
import { AllowanceRules, TakeAllowances, type AllowanceProps } from './Allowances';

type Known = Pick<PayItem, 'label' | 'code' | 'unit'>;
interface Props {
  year: number;
  month: number;
  /** Everybody with a contract in the month. */
  people: Array<{ id: string; name: string }>;
  items: PayItem[];
  known: Known[];
  /** How many items the month before has. */
  before: number;
  /** Payroll reads, admins enter. */
  canEdit: boolean;
  allowances: Pick<AllowanceProps, 'rules' | 'suggestions' | 'untimed' | 'places' | 'departments'>;
  /** opens what is counted from the times at once */
  startRules?: boolean;
}

async function call(method: 'POST' | 'DELETE', body: object): Promise<{ count?: number; left?: number; counted?: number; labels?: string[]; error?: string }> {
  const r = await fetch('/api/admin/pay-items', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung.' };
}

const copied = (n: number, left: number, counted: number) =>
  [
    n ? `${n} ${n === 1 ? 'Eintrag' : 'Einträge'} vom Vormonat übernommen. Bitte prüfen, ob alles noch stimmt.` : 'Nichts übernommen.',
    left ? `${left} ${left === 1 ? 'wurde' : 'wurden'} ausgelassen: Es gibt für die Person schon einen gleichnamigen Eintrag, oder sie hat in diesem Monat keinen Vertrag.` : '',
    counted ? 'Berechnete Zulagen, Kilometergeld, Geld für Dienstreisen und Auslagen kommen nicht mit, sie gelten je Monat.' : '',
  ].filter(Boolean).join(' ');

/** What payroll gets besides hours and days: bonuses, allowances, kilometres, deductions. */
export function PayItems({ year, month, people, items, known, before, canEdit, allowances, startRules }: Props) {
  const router = useRouter();
  /** Until the new numbers are there, nobody opens or takes over those of before. */
  const [loading, startLoading] = useTransition();
  const refresh = () => startLoading(() => router.refresh());
  const [adding, setAdding] = useState(false);
  const [ruling, setRuling] = useState(!!startRules && canEdit);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const persons = [...new Map(items.map((i) => [i.userId, i.name]))];

  async function run(key: string, method: 'POST' | 'DELETE', body: object, done: (count: number, left: number, counted: number, labels: string[]) => string) {
    setBusy(key);
    setMessage(null);
    const d = await call(method, body);
    setBusy(null);
    setMessage(d.error ? { ok: false, text: d.error } : { ok: true, text: done(d.count ?? 0, d.left ?? 0, d.counted ?? 0, d.labels ?? []) });
    refresh();
  }

  return (
    <Card id="zulagen" title="Zulagen und Prämien" className="mt-4 scroll-mt-20">
      <p className="text-sm text-muted mb-3">Was die Lohnverrechnung außer Stunden und Tagen braucht: Prämien, Zulagen, Kilometer, Abzüge. Es steht in den Lohnarten (Excel und CSV). Vorgesetzte und Mitarbeiter:innen sehen es hier nicht.</p>
      {persons.length > 0 && (
        <ul className="divide-y divide-line text-sm mb-3" data-testid="pay-items">
          {persons.map(([id, name]) => (
            <li key={id} className="py-2">
              <div className="font-medium [overflow-wrap:anywhere]">{name}</div>
              <ul>
                {items
                  .filter((i) => i.userId === id)
                  .map((i) => (
                    <li key={i.id} className="flex items-center gap-2 min-h-9">
                      <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                        {i.code && <span className="text-muted">{i.code} </span>}
                        {i.label}
                      </span>
                      <span className="tabular-nums shrink-0">{fmtAmount(i.qty, i.unit)}</span>
                      {i.reported ? (
                        <span className="text-xs text-muted w-16 text-right shrink-0">gemeldet</span>
                      ) : (
                        canEdit && (
                          <span className="w-16 text-right shrink-0">
                            <button className="btn-ghost btn-sm" aria-label={`${i.label} von ${name} entfernen`} disabled={!!busy} onClick={() => confirm(`${i.label} (${fmtAmount(i.qty, i.unit)}) von ${name} entfernen?${i.allowance === JOURNEY_ITEMS ? ' Taggeld und Nächtigungsgeld derselben Dienstreisen gehen nur gemeinsam.' : ''}`) && void run(i.id, 'DELETE', { id: i.id }, (_n, _l, _c, labels) => `${labels.join(' und ')} von ${name} entfernt.${labels.length > 1 ? ' Beides gehört zu denselben Dienstreisen, die jetzt wieder offen sind.' : ''}`)}>
                              <X className="w-4 h-4" />
                            </button>
                          </span>
                        )
                      )}
                    </li>
                  ))}
              </ul>
            </li>
          ))}
        </ul>
      )}
      {!canEdit && !items.length && <p className="text-sm">Für diesen Monat ist nichts eingetragen.</p>}
      {message && (
        <p role="status" className={`text-sm mb-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      {canEdit && (
        <TakeAllowances
          {...{ year, month }}
          {...allowances}
          {...{ loading, refresh }}
          onSaved={(text) => {
            setMessage({ ok: true, text });
            refresh();
          }}
        />
      )}
      {canEdit && (
        <div className="flex flex-wrap gap-2">
          <button className="btn-secondary btn-sm" onClick={() => setAdding(true)} disabled={!people.length}>
            <Plus className="w-4 h-4" /> Eintragen
          </button>
          {before > 0 && (
            <button className="btn-ghost btn-sm" disabled={!!busy} onClick={() => void run('copy', 'POST', { action: 'copy', year, month }, copied)}>
              {busy === 'copy' ? <Spinner /> : <Copy className="w-4 h-4" />} Vom Vormonat übernehmen
            </button>
          )}
          <button className="btn-ghost btn-sm" onClick={() => setRuling(true)} disabled={loading}>
            <Calculator className="w-4 h-4" /> Aus den Zeiten berechnen
          </button>
        </div>
      )}
      {ruling && <AllowanceRules {...{ year, month, refresh }} {...allowances} onClose={() => setRuling(false)} />}
      {adding && (
        <PayItemSheet
          {...{ year, month, people, known }}
          onClose={() => setAdding(false)}
          onFailed={(text) => setMessage({ ok: false, text })}
          onSaved={(text) => {
            setAdding(false);
            setMessage({ ok: true, text });
            refresh();
          }}
        />
      )}
    </Card>
  );
}

const ALL = 'all';

function PayItemSheet({ year, month, people, known, onClose, onFailed, onSaved }: Pick<Props, 'year' | 'month' | 'people' | 'known'> & { onClose: () => void; /** also seen when the window was closed meanwhile */ onFailed: (text: string) => void; onSaved: (text: string) => void }) {
  const [v, set] = useState({ who: '', label: '', code: '', qty: '', unit: 'eur' as PayUnit });
  /** Number and unit come from an earlier item of this name and go again with it. */
  const [filled, setFilled] = useState(false);
  const request = useRef(newId());
  const setV = (next: typeof v) => {
    request.current = newId();
    set(next);
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function setLabel(label: string) {
    const same = filled || (!v.code && v.unit === 'eur') ? known.find((k) => k.label === label) : undefined;
    setV({ ...v, label, ...(same ? { code: same.code, unit: same.unit } : filled && { code: '', unit: 'eur' }) });
    setFilled(!!same);
  }
  async function save(e: FormEvent) {
    e.preventDefault();
    const qty = parseAmount(v.qty);
    if (qty === null || Math.abs(qty) > 1_000_000) return setError('Bitte einen Betrag oder eine Menge angeben, z. B. 150 oder 12,50. Ein Abzug bekommt ein Minus davor.');
    setBusy(true);
    setError(null);
    const d = await call('POST', { action: 'add', year, month, userIds: v.who === ALL ? people.map((p) => p.id) : [v.who], label: v.label.trim(), code: v.code.trim(), qty, unit: v.unit, request: request.current });
    setBusy(false);
    if (d.error) {
      onFailed(`Nicht gespeichert: ${d.error}`);
      return setError(d.error);
    }
    const amount = `${v.label.trim()} (${fmtAmount(qty, v.unit)})`;
    onSaved(v.who === ALL ? `${amount} für ${people.length} Personen eingetragen.` : `${amount} für ${people.find((p) => p.id === v.who)?.name} eingetragen.`);
  }

  return (
    <Sheet title={`Für ${fmtMonth(year, month)} eintragen`} onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <Field label="Für wen" htmlFor="pi-who">
          <select id="pi-who" className="input" value={v.who} onChange={(e) => setV({ ...v, who: e.target.value })} required>
            <option value="">Bitte wählen</option>
            {people.length > 1 && <option value={ALL}>Alle ({people.length} Personen)</option>}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Was" htmlFor="pi-label">
          <input id="pi-label" className="input" list="pi-known" value={v.label} onChange={(e) => setLabel(e.target.value)} maxLength={80} required placeholder="z. B. Prämie" autoComplete="off" />
          <datalist id="pi-known">
            {known.map((k) => (
              <option key={k.label} value={k.label} />
            ))}
          </datalist>
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Betrag oder Menge" htmlFor="pi-qty">
            <input id="pi-qty" className="input" inputMode="text" value={v.qty} onChange={(e) => setV({ ...v, qty: e.target.value })} required placeholder="150,00" autoComplete="off" />
          </Field>
          <Field label="Einheit" htmlFor="pi-unit">
            <select id="pi-unit" className="input" value={v.unit} onChange={(e) => {
                setFilled(false);
                setV({ ...v, unit: e.target.value as PayUnit });
              }}>
              {Object.entries(PAY_UNITS).map(([k, name]) => (
                <option key={k} value={k}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <Field label="Lohnart (Nummer)" htmlFor="pi-code">
          <input id="pi-code" className="input" value={v.code} onChange={(e) => {
              setFilled(false);
              setV({ ...v, code: e.target.value });
            }} maxLength={20} placeholder="optional" autoComplete="off" aria-describedby="pi-code-hint" />
          <p id="pi-code-hint" className="text-xs text-muted mt-1">Die Nummer kennt deine Lohnverrechnung. Beim nächsten Mal steht sie schon da.</p>
        </Field>
        <p className="text-xs text-muted">Ist ein Betrag netto gemeint, schreib es dazu. Bitte keine Gründe eintragen, die mit Gesundheit oder Privatem zu tun haben.</p>
        {error && (
          <p className="text-sm text-red-700" role="alert">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy || !v.who || !v.label.trim() || !v.qty.trim()}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
      </form>
    </Sheet>
  );
}
