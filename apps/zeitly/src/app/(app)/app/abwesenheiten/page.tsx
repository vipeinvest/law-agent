import Link from 'next/link';
import { getDb } from '@/db/client';
import { usesRoster } from '@/lib/availability';
import { requireSession } from '@/lib/auth';
import { correctionView, listCorrections } from '@/lib/correction-store';
import { removalOf } from '@/lib/corrections';
import { listAbsences } from '@/lib/repo';
import { vacationYear } from '@/lib/vacation';
import { addDays, toISODate } from '@/domain/time';
import { fmtDate, fmtDays, fmtNumber, ofDays, vacationParts } from '@/lib/format';
import { Card, PageHeader, Stat } from '@/components/ui';
import { CorrectionList } from '@/components/CorrectionList';
import { AbsenceForm } from './AbsenceForm';
import { AbsenceTable } from './AbsenceTable';

export const dynamic = 'force-dynamic';

export default async function AbsencesPage({ searchParams }: { searchParams: { von?: string; bis?: string } }) {
  const s = await requireSession();
  const db = await getDb();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const year = Number(today.slice(0, 4));
  const rows = await listAbsences(db, s.org.id, s.user.id, `${year - 1}-01-01`, addDays(today, 400));
  const [vacation, next] = await Promise.all([vacationYear(db, s.org, s.user, year, today), vacationYear(db, s.org, s.user, year + 1, today)]);
  const upcoming = rows.filter((r) => r.date_to >= today).sort((a, b) => (a.date_from < b.date_from ? -1 : 1));
  const past = rows.filter((r) => r.date_to < today).sort((a, b) => (a.date_from > b.date_from ? -1 : 1)).slice(0, 30);
  const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const removal = await removalOf(db, s, s.user.id, [...upcoming, ...past]);
  const asked = (await listCorrections(db, s.org.id, [s.user.id])).filter((c) => c.action.startsWith('absence') && (c.status === 'open' || (c.status !== 'withdrawn' && c.decided_at! >= addDays(today, -30)))).map((c) => correctionView(c, s.user.id, tz));
  return (
    <div>
      <PageHeader
        title="Abwesenheiten"
        subtitle="Urlaub beantragen, Krankenstand melden, Zeitausgleich nehmen"
        action={
          (await usesRoster(db, s.org.id)) && (
            <Link href="/app/verfuegbarkeit" className="btn-ghost btn-sm border border-line">
              Verfügbarkeit
            </Link>
          )
        }
      />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3 mb-4">
        <div className="col-span-2 sm:col-span-1 grid">
          <Stat label="Urlaub offen" value={fmtDays(vacation.left)} hint={`${ofDays(vacation.available)} ${year}`} tone={vacation.left < 0 ? 'warn' : 'default'} />
        </div>
        <Stat label="Urlaub genommen" value={fmtDays(vacation.taken)} hint={vacation.ahead + vacation.requested > 0 ? `${fmtDays(vacation.ahead)} genehmigt, ${fmtDays(vacation.requested)} beantragt` : vacation.start && !vacation.start.date.endsWith('-01-01') ? `seit ${fmtDate(vacation.start.date)}` : `bis heute, ${year}`} />
        <Stat label="Krankenstand" value={fmtDays(vacation.sickDays)} hint={`bis heute, ${year}`} />
      </div>
      <div className="text-sm text-muted -mt-1 mb-4 space-y-1">
        {(vacation.start || !!vacation.carryOver || vacation.corrections !== 0) && <p data-testid="vacation-parts">{vacationParts(vacation)}</p>}
        {next.ahead + next.requested > 0 && (
          <p>
            Für {next.year} sind {fmtDays(next.ahead + next.requested)} geplant, offen bleiben {fmtNumber(next.left)} {ofDays(next.available)}{next.carryOver ? ` (mit ${fmtDays(next.carryOver)} Übertrag aus ${year})` : ''}.
          </p>
        )}
      </div>
      <Card title="Neue Abwesenheit" className="mb-4">
        <AbsenceForm key={searchParams.von} today={today} from={day(searchParams.von)} to={day(searchParams.bis)} />
      </Card>
      {asked.length > 0 && (
        <Card title="Korrekturanträge" className="mb-4">
          <CorrectionList items={asked} />
        </Card>
      )}
      <Card title="Bevorstehend & laufend" className="mb-4">
        <AbsenceTable rows={upcoming} removal={removal} />
      </Card>
      <Card title="Vergangen">
        <AbsenceTable rows={past} removal={removal} />
      </Card>
    </div>
  );
}
