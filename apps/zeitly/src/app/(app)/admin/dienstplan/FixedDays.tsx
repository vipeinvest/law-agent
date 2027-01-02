'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';
import type { FixedDays as Person } from '@/lib/fixed-days';

/** Contracts with fixed days beside a plan with others: one click, and the hours to do come from the plan. */
function FixedDaysOpen({ monday, people }: { monday: string; people: Person[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const ready = people.filter((p) => !p.why);
  const one = people.length === 1;
  const shown = people.length > 4 ? 3 : people.length;
  async function follow() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/fixed-days', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ monday, ids: ready.map((p) => p.userId) }) }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setError(res ? ((await res.json().catch(() => null))?.error ?? 'Nicht gespeichert.') : 'Keine Verbindung. Bitte nochmals versuchen.');
    router.refresh();
  }
  return (
    <div className="card p-4 mb-4 bg-amber-50 text-amber-900 text-sm" data-testid="fixed-days">
      <p>
        {one ? 'Im Vertrag stehen feste Arbeitstage, im Plan andere: ' : `Bei ${people.length} Personen stehen im Vertrag feste Arbeitstage, im Plan andere: `}
        {people.slice(0, shown).map((p) => `${p.name} (${p.days})`).join(', ')}
        {people.length > shown && ` und ${people.length - shown} weitere`}. Das Zeitkonto erwartet dann Stunden an freien Tagen. Arbeitet {one ? 'die Person' : 'ihr'} immer nach Dienstplan, nimm die Soll-Zeit von dort.
      </p>
      {people.filter((p) => p.why).map((p) => (
        <p key={p.userId} className="mt-1">
          <Link className="underline" href={`/admin/mitarbeiter/${p.userId}?tab=stammdaten`}>{p.name}</Link>: {p.why}, bitte einzeln ändern.
        </p>
      ))}
      {ready.length > 0 && (
        <button type="button" className="btn-secondary btn-sm mt-3" onClick={follow} disabled={busy}>
          {busy ? <Spinner /> : ready.length === people.length ? 'Soll-Zeit aus dem Dienstplan nehmen' : `Soll-Zeit bei ${ready.length === 1 ? ready[0].name : `${ready.length} Personen`} aus dem Dienstplan nehmen`}
        </button>
      )}
      {error && <p role="alert" className="mt-2 text-red-700">{error}</p>}
    </div>
  );
}

export const FixedDays = whileOpen(FixedDaysOpen);
