import Link from 'next/link';
import { getDb } from '@/db/client';
import { usesRoster } from '@/lib/availability';
import { requireSession } from '@/lib/auth';
import { correctionView, listCorrections } from '@/lib/correction-store';
import { removalOf } from '@/lib/corrections';
import { listAbsences } from '@/lib/repo';
import { timeOffAccount } from '@/lib/time-off';
import { careLeave, vacationYear } from '@/lib/vacation';
import { addDays, toISODate } from '@/domain/time';
import { getT } from '@/i18n/server';
import { trialOf } from '@/lib/trial';
import { fmtDate, fmtDays, fmtNumber, careLeaveText, ofDays, vacationParts } from '@/lib/format';
import { Card, PageHeader, Stat } from '@/components/ui';
import { CorrectionList } from '@/components/CorrectionList';
import { AbsenceForm } from './AbsenceForm';
import { AbsenceTable } from './AbsenceTable';

export const dynamic = 'force-dynamic';

export default async function AbsencesPage({ searchParams }: { searchParams: { von?: string; bis?: string } }) {
  const s = await requireSession();
  const t = await getT(s.user);
  const db = await getDb();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const year = Number(today.slice(0, 4));
  const rows = await listAbsences(db, s.org.id, s.user.id, `${year - 1}-01-01`, addDays(today, 400));
  const [vacation, next, care] = await Promise.all([vacationYear(db, s.org, s.user, year, today), vacationYear(db, s.org, s.user, year + 1, today), careLeave(db, s.org, s.user, today)]);
  const timeOff = await timeOffAccount(db, s.org, s.user, today);
  const upcoming = rows.filter((r) => r.date_to >= today).sort((a, b) => (a.date_from < b.date_from ? -1 : 1));
  const past = rows.filter((r) => r.date_to < today).sort((a, b) => (a.date_from > b.date_from ? -1 : 1)).slice(0, 30);
  const day = (v?: string) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : undefined);
  const removal = await removalOf(db, s, s.user.id, [...upcoming, ...past]);
  const asked = (await listCorrections(db, s.org.id, [s.user.id])).filter((c) => c.action.startsWith('absence') && (c.status === 'open' || (c.status !== 'withdrawn' && c.decided_at! >= addDays(today, -30)))).map((c) => correctionView(c, s.user.id, tz, undefined, t));
  const coming = { year: next.year, planned: fmtDays(next.ahead + next.requested, t), left: fmtNumber(next.left), total: ofDays(next.available - next.after, t) };
  return (
    <div>
      <PageHeader
        title={t('Abwesenheiten')}
        subtitle={t('Urlaub beantragen, Krankenstand melden, Zeitausgleich nehmen')}
        action={
          (await usesRoster(db, s.org.id)) && (
            <Link href="/app/verfuegbarkeit" className="btn-ghost btn-sm border border-line">
              {t('Verfügbarkeit')}
            </Link>
          )
        }
      />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 sm:gap-3 mb-4">
        <div className="col-span-2 sm:col-span-1 grid">
          <Stat label={t('Urlaub offen')} value={vacation.unknown ? '–' : fmtDays(vacation.left, t)} hint={vacation.unknown ? t('Stand noch nicht eingetragen') : t('{total} {year}', { total: ofDays(vacation.available - vacation.after, t), year })} tone={vacation.left < 0 && !vacation.unknown ? 'warn' : 'default'} />
        </div>
        <Stat label={t('Urlaub genommen')} value={fmtDays(vacation.taken, t)} hint={vacation.ahead + vacation.requested > 0 ? t('{approved} genehmigt, {requested} beantragt', { approved: fmtDays(vacation.ahead, t), requested: fmtDays(vacation.requested, t) }) : vacation.start && !vacation.start.date.endsWith('-01-01') ? t('seit {date}', { date: fmtDate(vacation.start.date) }) : t('bis heute, {year}', { year })} />
        <Stat label={t('Krankenstand')} value={fmtDays(vacation.sickDays, t)} hint={t('bis heute, {year}', { year })} />
      </div>
      <div className="text-sm text-muted -mt-1 mb-4 space-y-1">
        {(vacation.start || !!vacation.carryOver || vacation.corrections !== 0 || vacation.after > 0) && <p data-testid="vacation-parts">{vacationParts(vacation, t)}</p>}
        {vacation.old > 0 && (
          <p className="text-ink" data-testid="vacation-old">
            {t('Davon aus {year} oder früher: {days}.', { year: year - 2, days: fmtDays(vacation.old, t) })}{' '}
            {vacation.past > 0 ? t('Dieser Urlaub kann verjähren, plane ihn bitte bald ein.') : t('Dieser Urlaub kann nach dem {date} verjähren, plane ihn bitte bald ein.', { date: fmtDate(`${year}-12-31`) })}
          </p>
        )}
        {care.days > 0 && <p data-testid="care-leave">{careLeaveText(care, t)}</p>}
        {!next.unknown && next.ahead + next.requested > 0 && (
          <p>
            {next.carryOver ? t('Für {year} sind {planned} geplant, offen bleiben {left} {total} (mit {days} Übertrag aus {before}).', { ...coming, days: fmtDays(next.carryOver, t), before: year }) : t('Für {year} sind {planned} geplant, offen bleiben {left} {total}.', coming)}
          </p>
        )}
      </div>
      {!trialOf(s.org)?.over && (
        <Card title={t('Neue Abwesenheit')} className="mb-4">
          <AbsenceForm key={searchParams.von} today={today} from={day(searchParams.von)} to={day(searchParams.bis)} timeOff={timeOff} />
        </Card>
      )}
      {asked.length > 0 && (
        <Card title={t('Korrekturanträge')} className="mb-4">
          <CorrectionList items={asked} />
        </Card>
      )}
      <Card title={t('Bevorstehend & laufend')} className="mb-4">
        <AbsenceTable rows={upcoming} removal={removal} />
      </Card>
      <Card title={t('Vergangen')}>
        <AbsenceTable rows={past} removal={removal} />
      </Card>
    </div>
  );
}
