import Link from 'next/link';
import { Card } from '@/components/ui';
import { getDb } from '@/db/client';
import type { Session } from '@/lib/auth';
import { extraHours, quarterOf, quarterRange } from '@/lib/extra-hours';
import { fmtDate, fmtH } from '@/lib/format';

/** Extra hours of part-time staff to be made up for before the quarter ends. Comes after the rest of the page: it takes longer. */
export async function ExtraHoursCard({ s, year, month, department, today }: { s: Session; year: number; month: number; department: string | null; today: string }) {
  const quarter = quarterOf(month);
  const quarterEnd = quarterRange(year, quarter).to;
  const extra = (await extraHours(await getDb(), s, year, quarter, { department })).filter((p) => p.open > 0);
  if (!extra.length) return null;
  return (
    <Card title={`Mehrarbeit bei Teilzeit, ${quarter}. Quartal ${year}`} className="mb-4">
      <p className="text-sm text-muted mb-2">
        {today <= quarterEnd ? `Was bis ${fmtDate(quarterEnd)} nicht durch Zeitausgleich ausgeglichen ist, kostet in der Regel 25 % Zuschlag.` : 'Diese Stunden wurden im Quartal nicht ausgeglichen. Dafür fallen in der Regel 25 % Zuschlag an.'} Ein Richtwert aus den gebuchten Zeiten: Ein Kollektivvertrag kann anderes vorsehen.
      </p>
      <ul className="divide-y divide-line text-sm" data-testid="extra-hours">
        {extra.map((p) => (
          <li key={p.userId}>
            <Link href={`/admin/mitarbeiter/${p.userId}?tab=urlaub`} className="py-2 flex flex-wrap items-baseline justify-between gap-x-4 hover:bg-black/5">
              <span>
                <span className="font-medium">{p.name}</span>
                {p.uncounted > 0 && <span className="block text-muted">{fmtH(p.uncounted)} davon stehen in einem schon freigegebenen Monat nicht als Mehrarbeit. Zum Nachtragen den Monat wieder öffnen und neu freigeben.</span>}
                {p.planned > 0 && <span className="block text-muted">{p.planned >= p.open ? 'Zeitausgleich dafür ist schon eingetragen' : `${fmtH(p.planned)} Zeitausgleich sind schon eingetragen`}</span>}
              </span>
              <span className="tabular-nums font-semibold">{fmtH(p.open - p.planned)} offen</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
