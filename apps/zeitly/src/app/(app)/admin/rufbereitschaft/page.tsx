import Link from 'next/link';
import { getDb } from '@/db/client';
import { addDays, toISODate, weekStart } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { dutyPlan, lastHours, type PlannedBlock } from '@/lib/oncall';
import { fmtDate } from '@/lib/format';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { StandsIn } from '../StandsIn';
import { BookFor, ChangeDuty, PlanDuty } from './Duties';

export const dynamic = 'force-dynamic';

export default async function OncallPage() {
  const s = await requireSession('manager');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const { people, blocks } = await dutyPlan(db, s, addDays(today, -62), addDays(today, 800));
  const choice = people.map((u) => ({ id: u.id, name: u.name, mailed: !!u.email && u.id !== s.user.id }));
  // a night that began yesterday still goes on this morning
  const [past, ahead] = [blocks.filter((b) => b.past === b.days.length), blocks.filter((b) => b.past < b.days.length)];
  const plan = people.length > 0 && <PlanDuty people={choice} from={addDays(weekStart(today), 7)} hours={await lastHours(db, s.org.id)} primary={!blocks.length} />;
  const list = (items: PlannedBlock[], id: string) => (
    <ul className="divide-y divide-line" data-testid={id}>
      {items.map((b) => (
        <li key={`${b.userId} ${b.days[0].date}`} className="flex items-start justify-between gap-3 p-4">
          <div className="min-w-0 text-sm">
            <p className="font-semibold [overflow-wrap:anywhere]">{b.name}</p>
            <p className="tabular-nums">{b.text}</p>
            {b.missing.length > 0 && <Badge tone="red" className="mt-1">{b.missing.length === b.days.length ? 'nicht da' : `nicht da: ${b.missing.map((d) => fmtDate(d, { weekday: true, year: false })).join(', ')}`}</Badge>}
            {b.past > 0 && <p className="text-muted">{b.booked === b.past ? 'eingetragen' : `${b.booked} von ${b.past} ${b.past === 1 ? 'Tag' : 'Tagen'} eingetragen`}</p>}
            {b.closed > 0 && <p className="text-muted">{b.closed === 1 ? 'Ein Tag fehlt, sein Monat ist' : `${b.closed} Tage fehlen, ihr Monat ist`} aber schon abgeschlossen.</p>}
            {b.due.length > 0 && <BookFor userId={b.userId} name={b.name} dates={b.due} />}
          </div>
          <ChangeDuty block={b} people={choice} />
        </li>
      ))}
    </ul>
  );
  return (
    <div className="space-y-4">
      <PageHeader title="Rufbereitschaft" subtitle="Wer wann erreichbar sein muss" action={plan || undefined} />
      <StandsIn s={s} />
      {!ahead.length && (
        <Card>
          <EmptyState title="Niemand eingeteilt" text="Wähle, wer sich abwechselt und ab wann. Fairhours verteilt die Wochen reihum, verständigt alle und zählt mit, wie viele Tage erlaubt sind." />
        </Card>
      )}
      {ahead.length > 0 && <Card padded={false}>{list(ahead, 'duty-plan')}</Card>}
      {past.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm underline">Die letzten zwei Monate</summary>
          <Card padded={false} className="mt-2">
            {list([...past].reverse(), 'duty-past')}
          </Card>
        </details>
      )}
      <p className="text-sm text-muted">
        In die Zeiten kommt die Rufbereitschaft erst, wenn die Person sie nachher mit einem Klick übernimmt. Für alle, die Fairhours nicht selbst öffnen, trägst du sie hier ein. Schichten planst du im{' '}
        <Link href="/admin/dienstplan" className="underline">
          Dienstplan
        </Link>
        .
      </p>
    </div>
  );
}
