'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Spinner } from '@/components/ui';
import { parseEuro } from '@/domain/costs';
import { send } from './send';

/** What an hour of each person costs; one figure for everybody saves typing it again and again. */
function RateTableOpen({ people }: { people: Array<{ id: string; name: string }> }) {
  const router = useRouter();
  const [rates, setRates] = useState<Record<string, string>>({});
  const [all, setAll] = useState('');
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const filled = people.filter((p) => rates[p.id]?.trim());
  const value = (text: string) => ((n) => (n !== null && n <= 1000 ? n : null))(parseEuro(text));

  async function submit(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    const wrong = Object.fromEntries(filled.filter((p) => value(rates[p.id]) === null).map((p) => [p.id, 'Bitte einen Betrag angeben, z. B. 28,50.']));
    setErrors(wrong);
    if (Object.keys(wrong).length) return;
    setBusy(true);
    const failed: Record<string, string> = {};
    for (const p of filled) {
      const error = await send('PATCH', '/api/admin/users', { id: p.id, hourlyCost: value(rates[p.id]) });
      if (error) failed[p.id] = error;
      else drop(p.id);
    }
    setErrors(failed);
    setBusy(false);
    const saved = filled.length - Object.keys(failed).length;
    setMsg(`${saved === 1 ? '1 Kostensatz' : `${saved} Kostensätze`} gespeichert.${Object.keys(failed).length ? ' Der Rest steht noch in der Liste.' : ''}`);
    router.refresh();
  }
  const drop = (id: string) => setRates(({ [id]: _, ...rest }) => rest);

  return (
    <form onSubmit={submit} className="space-y-4">
      {people.length > 1 && (
        <div className="flex flex-wrap items-end gap-2">
          <div>
            <label className="label" htmlFor="rate-all">
              Gleicher Satz für alle
            </label>
            <input id="rate-all" className="input w-32" inputMode="decimal" placeholder="z. B. 28,50" value={all} onChange={(e) => setAll(e.target.value)} />
          </div>
          <button type="button" className="btn-secondary" disabled={!all.trim()} onClick={() => setRates((now) => Object.fromEntries(people.map((p) => [p.id, now[p.id]?.trim() ? now[p.id] : all])))}>
            Überall einsetzen, wo nichts steht
          </button>
        </div>
      )}
      <ul className="divide-y divide-line" data-testid="missing-rates">
        {people.map((p) => (
          <li key={p.id} className="py-2">
            <div className="flex items-center justify-between gap-3">
              <span className="font-medium text-sm min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
              <span className="flex items-center gap-2 text-sm">
                <input
                  className="input w-24 text-right"
                  aria-label={`Kostensatz von ${p.name} in Euro je Stunde`}
                  inputMode="decimal"
                  value={rates[p.id] ?? ''}
                  onChange={(e) => {
                    setRates((now) => ({ ...now, [p.id]: e.target.value }));
                    setErrors(({ [p.id]: _, ...rest }) => rest);
                  }}
                />
                €
              </span>
            </div>
            {errors[p.id] && (
              <p role="alert" className="text-sm text-red-700">
                {errors[p.id]}
              </p>
            )}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={busy || !filled.length}>
          {busy ? <Spinner /> : 'Speichern'}
        </button>
        <span className="text-sm text-muted">Was du leer lässt, bleibt offen.</span>
      </div>
      {msg && (
        <p role="status" className="text-sm">
          {msg}
        </p>
      )}
    </form>
  );
}

export const RateTable = whileOpen(RateTableOpen);
