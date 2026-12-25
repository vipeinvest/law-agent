import Link from 'next/link';
import type { Db } from '@/db/client';
import type { Session } from '@/lib/auth';
import { toISODate } from '@/domain/time';
import { oldVacation, reminderPeople } from '@/lib/vacation-reminders';
import { Card } from '@/components/ui';

/** Only while somebody has not been told: after that the page of absences is enough. */
export async function OldVacationHint({ db, s, department }: { db: Db; s: Session; department?: string | null }) {
  const open = (await oldVacation(db, s, await reminderPeople(db, s, department))).filter((p) => !p.told);
  if (!open.length) return null;
  const year = Number(toISODate(new Date(), s.org.time_zone).slice(0, 4));
  const names = open.slice(0, 5).map((p) => p.name).join(', ');
  return (
    <Card title="Alter Urlaub" className="mb-4">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm" data-testid="old-vacation-hint">
        <p className="min-w-0 flex-1 basis-60">
          <span className="font-medium">
            {names}
            {open.length > 5 && ` und ${open.length - 5} weitere`}
          </span>{' '}
          <span className="text-muted">{open.length === 1 ? 'hat' : 'haben'} noch Urlaub aus {year - 2} oder früher und dazu heuer noch keinen Hinweis bekommen, dass er verjähren kann.</span>
        </p>
        <Link href="/admin/abwesenheiten#alter-urlaub" className="btn-secondary btn-sm">
          Ansehen
        </Link>
      </div>
    </Card>
  );
}
