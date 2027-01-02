import type { ReactNode } from 'react';
import Link from 'next/link';
import { fmtTime } from '@/lib/format';
import type { Guest } from '@/lib/guests';
import type { TodayRow } from '@/lib/today';
import type { TodayState } from '@/domain/today';
import { CallLink } from '@/components/CallLink';
import { Badge, Card } from '@/components/ui';

const GROUPS: Array<[TodayState, string]> = [
  ['late', 'Fehlt laut Plan'],
  ['working', 'Arbeitet'],
  ['planned', 'Laut Plan im Dienst'],
  ['expected', 'Kommt noch'],
  ['away', 'Abwesend'],
  ['done', 'Schon erfasst'],
  ['open', 'Noch keine Zeiten'],
];

/** Payroll sees the names, but has no page of a person. */
export function PersonLink({ id, query = '', className, children }: { id: string | false; query?: string; className: string; children: ReactNode }) {
  return id ? <Link href={`/admin/mitarbeiter/${id}${query}`} className={className}>{children}</Link> : <span className="font-medium">{children}</span>;
}

/** The team at a glance: who is there, who is away and who is missing according to the published plan. */
export function Today({ rows, guests, timeZone, canCall }: { rows: TodayRow[]; guests: Guest[]; timeZone: string; canCall: boolean }) {
  const groups = GROUPS.map(([state, label]) => ({ state, label, people: rows.filter((r) => r.state === state) })).filter((g) => g.people.length);
  const free = rows.filter((r) => r.state === 'off');
  const off = free.length;
  return (
    <Card title="Heute" className="mb-4" action={<span className="text-xs text-muted">Stand {fmtTime(new Date().toISOString(), timeZone)}</span>}>
      {groups.length > 0 && (
        <dl className="divide-y divide-line text-sm" data-testid="today">
          {groups.map(({ state, label, people }) => (
            <div key={state} className="py-2.5 sm:grid sm:grid-cols-[11rem_minmax(0,1fr)] sm:gap-4">
              <dt className={state === 'late' ? 'font-semibold text-red-700' : 'font-semibold'}>
                {label} <span className="tabular-nums font-normal text-muted">({people.length})</span>
              </dt>
              <dd className="mt-1 sm:mt-0">
                <ul className="flex flex-wrap gap-x-5 gap-y-1.5">
                  {people.map((p) => (
                    <li key={p.userId} className="min-w-0 [overflow-wrap:anywhere]">
                      <PersonLink id={canCall && p.userId} className="font-medium hover:underline">
                        {p.name}
                      </PersonLink>
                      {p.detail && <span className="text-muted"> {p.detail}</span>} {p.onBreak && <Badge tone="amber">Pause</Badge>} {canCall && p.phone && <CallLink phone={p.phone} name={p.name} />}
                    </li>
                  ))}
                </ul>
              </dd>
            </div>
          ))}
        </dl>
      )}
      {guests.length > 0 && (
        <p className="mt-2 text-sm [overflow-wrap:anywhere]" data-testid="today-guests">
          <span className="font-semibold">Aus anderen Teams:</span> {guests.map((g) => `${g.name} ${g.start}–${g.end}${g.away ? ' (fällt aus)' : ''}`).join(', ')}
        </p>
      )}
      {groups.some((g) => g.state === 'planned') && <p className="mt-2 text-xs text-muted">„Laut Plan im Dienst“: Diese Personen verwenden die Uhr nicht, ihre Zeiten kommen später.</p>}
      {off > 0 && (
        <details className="mt-2 text-sm" data-testid="today-free">
          <summary className="cursor-pointer text-muted py-1">{groups.length ? `${off} ${off === 1 ? 'Person hat' : 'Personen haben'} heute frei` : 'Heute hat niemand im Team Dienst'}</summary>
          <ul className="flex flex-wrap gap-x-5 gap-y-1.5 mt-1">
            {free.map((p) => (
              <li key={p.userId} className="min-w-0 [overflow-wrap:anywhere]">
                <PersonLink id={canCall && p.userId} className="font-medium hover:underline">
                  {p.name}
                </PersonLink>{' '}
                {canCall && p.phone && <CallLink phone={p.phone} name={p.name} />}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Card>
  );
}
