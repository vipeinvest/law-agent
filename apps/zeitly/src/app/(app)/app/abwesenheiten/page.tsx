import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { listAbsences } from '@/lib/repo';
import { vacationYear } from '@/lib/vacation';
import { addDays, toISODate } from '@/domain/time';
import { ABSENCE_LABELS, fmtDate, fmtDays, fmtNumber } from '@/lib/format';
import { Badge, Card, PageHeader, Stat } from '@/components/ui';
import { AbsenceForm, AbsenceRowActions } from './AbsenceForm';

export const dynamic = 'force-dynamic';

export default async function AbsencesPage() {
  const s = await requireSession();
  const db = await getDb();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const year = Number(today.slice(0, 4));
  const rows = await listAbsences(db, s.org.id, s.user.id, `${year - 1}-01-01`, addDays(today, 400));
  const [vacation, next] = await Promise.all([vacationYear(db, s.org, s.user, year, today), vacationYear(db, s.org, s.user, year + 1, today)]);
  const upcoming = rows.filter((r) => r.date_to >= today).sort((a, b) => (a.date_from < b.date_from ? -1 : 1));
  const past = rows.filter((r) => r.date_to < today).sort((a, b) => (a.date_from > b.date_from ? -1 : 1)).slice(0, 30);
  return (
    <div>
      <PageHeader title="Abwesenheiten" subtitle="Urlaub beantragen, Krankenstand melden, Zeitausgleich nehmen" />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3 mb-4">
        <div className="col-span-2 sm:col-span-1 grid">
          <Stat label="Urlaub offen" value={fmtDays(vacation.left)} hint={`von ${fmtNumber(vacation.entitlement)} Tagen ${year}`} tone={vacation.left < 0 ? 'warn' : 'default'} />
        </div>
        <Stat label="Urlaub genommen" value={fmtDays(vacation.taken)} hint={vacation.ahead + vacation.requested > 0 ? `${fmtDays(vacation.ahead)} genehmigt, ${fmtDays(vacation.requested)} beantragt` : `bis heute, ${year}`} />
        <Stat label="Krankenstand" value={fmtDays(vacation.sickDays)} hint={`bis heute, ${year}`} />
      </div>
      {next.ahead + next.requested > 0 && (
        <p className="text-sm text-muted -mt-1 mb-4">
          Für {next.year} sind {fmtDays(next.ahead + next.requested)} geplant, offen bleiben {fmtNumber(next.left)} von {fmtNumber(next.entitlement)}.
        </p>
      )}
      <Card title="Neue Abwesenheit" className="mb-4">
        <AbsenceForm today={today} />
      </Card>
      <Card title="Bevorstehend & laufend" className="mb-4">
        <AbsenceTable rows={upcoming} canCancel />
      </Card>
      <Card title="Vergangen">
        <AbsenceTable rows={past} canCancel />
      </Card>
    </div>
  );
}

function AbsenceTable({ rows, canCancel }: { rows: Array<{ id: string; date_from: string; date_to: string; type: string; half_day: boolean; status: string; note: string | null }>; canCancel?: boolean }) {
  if (rows.length === 0) return <p className="text-sm text-muted">Keine Einträge.</p>;
  return (
    <ul className="divide-y divide-line">
      {rows.map((r) => (
        <li key={r.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
          <div>
            <div className="font-medium">
              {ABSENCE_LABELS[r.type]}
              {r.half_day ? ' (halber Tag)' : ''}
            </div>
            <div className="text-xs text-muted">
              {r.date_from === r.date_to ? fmtDate(r.date_from, { weekday: true }) : `${fmtDate(r.date_from, { weekday: true })} – ${fmtDate(r.date_to, { weekday: true })}`}
              {r.note && ` · ${r.note}`}
            </div>
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <Badge tone={r.status === 'approved' ? 'green' : r.status === 'rejected' ? 'red' : 'amber'}>{r.status === 'approved' ? 'Genehmigt' : r.status === 'rejected' ? 'Abgelehnt' : 'Beantragt'}</Badge>
            {canCancel && r.status === 'requested' && <AbsenceRowActions id={r.id} />}
          </div>
        </li>
      ))}
    </ul>
  );
}
