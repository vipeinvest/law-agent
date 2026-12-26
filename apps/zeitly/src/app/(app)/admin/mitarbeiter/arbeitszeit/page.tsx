import Link from 'next/link';
import { getDb } from '@/db/client';
import { isoDate } from '@/domain/fields';
import { addDays, toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { firstDay, weekGroups } from '@/lib/change-hours';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { ChangeHours } from './ChangeHours';

export const dynamic = 'force-dynamic';

export default async function ChangeHoursPage({ searchParams }: { searchParams: { ab?: string } }) {
  const s = await requireSession('admin');
  const today = toISODate(new Date(), s.org.time_zone);
  const [min, max] = [firstDay(today), addDays(today, 730)];
  const wanted = searchParams.ab ?? '';
  // contracts mostly change with a month
  const from = isoDate.safeParse(wanted).success && wanted >= min && wanted <= max ? wanted : `${addDays(min, 32).slice(0, 7)}-01`;
  const groups = await weekGroups(await getDb(), s, from);
  return (
    <div className="space-y-4 max-w-2xl">
      <PageHeader title="Arbeitszeit für mehrere ändern" subtitle={<Link href="/admin/mitarbeiter" className="underline">Zurück zu den Mitarbeiter:innen</Link>} />
      {groups.length ? (
        <ChangeHours groups={groups} from={from} min={min} max={max} today={today} />
      ) : (
        <Card>
          <EmptyState title="Noch niemand erfasst Arbeitszeit" text="Sobald Mitarbeiter:innen mit Arbeitszeit angelegt sind, kannst du ihre Stunden hier gemeinsam ändern." />
        </Card>
      )}
    </div>
  );
}
