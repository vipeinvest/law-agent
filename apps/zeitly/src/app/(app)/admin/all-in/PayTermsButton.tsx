'use client';
import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Sheet } from '@/components/Sheet';
import { Field, Spinner } from '@/components/ui';
import { hourOf, type PayTerms } from '@/domain/all-in';
import { fmtAmount, parseAmount } from '@/domain/pay-items';
import { fmtMonth } from '@/lib/format';

interface Props {
  person: { id: string; name: string };
  terms: PayTerms[];
  /** Month that a first entry counts from. */
  since: string;
  /** Divider that others in the company have. */
  divider: number | null;
  /** A salary is still needed from `since` on. */
  missing: boolean;
  parts: Array<{ from: string; part: number }>;
}
const euro = (n: number) => n.toFixed(2).replace('.', ',');
const monthText = (m: string) => fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5, 7)));

function PayTermsButtonOpen(props: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [loading, startLoading] = useTransition();
  const saved = () => {
    setOpen(false);
    startLoading(() => router.refresh());
  };
  return (
    <>
      <button className={`${props.terms.length ? 'btn-secondary' : 'btn-primary'} btn-sm shrink-0 no-print`} disabled={loading} onClick={() => setOpen(true)} aria-label={`${props.person.name}: ${props.terms.length ? 'Gehalt ändern' : 'Gehalt eintragen'}`}>
        {props.terms.length ? 'Gehalt ändern' : 'Gehalt eintragen'}
      </button>
      {open && <PayTermsSheet {...props} onClose={() => setOpen(false)} onSaved={saved} />}
    </>
  );
}

function PayTermsSheet({ person, terms, since, missing, divider, parts, onClose, onSaved }: Props & { onClose: () => void; onSaved: () => void }) {
  const last = terms.at(-1);
  const shown = missing ? undefined : last;
  const [v, setForm] = useState({ from: shown?.from ?? since, pay: shown ? euro(shown.pay) : '', base: shown ? euro(shown.base) : '', divider: String(last?.divider ?? divider ?? '').replace('.', ',') });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setV = (next: typeof v) => {
    setForm(next);
    setError(null);
  };
  const [pay, base, by] = [v.pay, v.base, v.divider].map((x) => parseAmount(x));

  async function send(method: 'POST' | 'DELETE', body: object) {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/pay-terms', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId: person.id, ...body }) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(false);
    if (!r?.ok) return setError(d?.error || 'Nicht gespeichert: Keine Verbindung zum Server.');
    onSaved();
  }
  function save(e: FormEvent) {
    e.preventDefault();
    if (!/^20\d\d-(0[1-9]|1[0-2])$/.test(v.from)) return setError('Bitte den Monat angeben, z. B. 2026-01.');
    if (!pay || pay < 1 || pay > 100_000) return setError('Bitte das Gehalt im Monat angeben, z. B. 3.800.');
    if (!base || base < 1) return setError('Bitte das Grundgehalt im Monat angeben, z. B. 3.100.');
    if (base > pay) return setError('Das Grundgehalt ist höher als das ganze Gehalt. Bitte die beiden Beträge prüfen.');
    if (!by || by < 50 || by > 250) return setError('Bitte den Teiler aus dem Kollektivvertrag angeben, z. B. 143.');
    void send('POST', { from: v.from, pay, base, divider: by });
  }
  return (
    <Sheet title={person.name} subtitle="Beträge brutto, für einen Monat" onClose={onClose}>
      <form onSubmit={save} className="space-y-3">
        <Field label="Gilt ab" htmlFor="pt-from" hint={last ? 'Nach einer Erhöhung den Monat ändern, ab dem sie gilt. Die früheren Beträge bleiben dann stehen.' : undefined}>
          <input id="pt-from" type="month" className="input" value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} placeholder="2026-01" required />
        </Field>
        <Field label="Gehalt mit All-in (€)" htmlFor="pt-pay" hint="Bei einer Überstundenpauschale: Grundgehalt und Pauschale zusammen.">
          <input id="pt-pay" className="input" inputMode="decimal" autoComplete="off" value={v.pay} onChange={(e) => setV({ ...v, pay: e.target.value })} placeholder="3.800" />
        </Field>
        <Field label="Davon Grundgehalt (€)" htmlFor="pt-base" hint="Steht im Dienstvertrag. Fehlt es dort, das Mindestgehalt laut Kollektivvertrag. Bei Teilzeit das für die vereinbarten Stunden.">
          <input id="pt-base" className="input" inputMode="decimal" autoComplete="off" value={v.base} onChange={(e) => setV({ ...v, base: e.target.value })} placeholder="3.100" />
        </Field>
        <Field label="Überstundenteiler" htmlFor="pt-div" hint={pay && base && by && base <= pay && by >= 50 ? `Eine Überstunde mit 50 % kostet damit ${fmtAmount(hourOf({ from: '', pay, base, divider: by, part: (parts.findLast((p) => p.from <= v.from) ?? parts[0])?.part }) * 1.5, 'eur')}.` : 'Steht im Kollektivvertrag, z. B. 143 oder 150. Bei Teilzeit den für Vollzeit eintragen.'}>
          <input id="pt-div" className="input" inputMode="decimal" autoComplete="off" value={v.divider} onChange={(e) => setV({ ...v, divider: e.target.value })} placeholder="143" />
        </Field>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        <button className="btn-primary" disabled={busy}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        {terms.length > 0 && (
          <div>
            <p className="label">Bisher eingetragen</p>
            <ul className="divide-y divide-line text-sm">
              {terms.map((t) => (
                <li key={t.from} className="flex items-center justify-between gap-3 py-1.5">
                  <span>
                    ab {monthText(t.from)}: {fmtAmount(t.pay, 'eur')}, davon {fmtAmount(t.base, 'eur')} Grundgehalt
                  </span>
                  <button type="button" className="btn-ghost btn-sm text-red-700" disabled={busy} aria-label={`Eintrag ab ${monthText(t.from)} löschen`} onClick={() => confirm(`Eintrag ab ${monthText(t.from)} löschen?`) && void send('DELETE', { from: t.from })}>
                    Löschen
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </form>
    </Sheet>
  );
}
export const PayTermsButton = whileOpen(PayTermsButtonOpen);
