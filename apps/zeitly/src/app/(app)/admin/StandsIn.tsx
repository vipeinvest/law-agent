import { getDb } from '@/db/client';
import type { Session } from '@/lib/auth';
import { standsInFor } from '@/lib/deputies';
import { fmtDate } from '@/lib/format';

/** On pages where a manager acts for "the team": whose team is part of it at the moment. */
export async function StandsIn({ s }: { s: Session }) {
  return (await standsInFor(await getDb(), s.user)).map((d) => (
    <p key={d.name} className="mb-4 rounded-lg bg-brand-soft px-4 py-3 text-sm" data-testid="stands-in">
      Du vertrittst <strong className="font-semibold">{d.name}</strong> bis {fmtDate(d.to)}. Alles auf dieser Seite gilt bis dahin auch für dieses Team.
    </p>
  ));
}
