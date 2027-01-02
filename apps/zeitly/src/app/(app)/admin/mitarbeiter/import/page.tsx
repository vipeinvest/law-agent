import Link from 'next/link';
import { hasRole, requireSession, sessionContext } from '@/lib/auth';
import { PageHeader } from '@/components/ui';
import { isoDate } from '@/domain/fields';
import { toISODate, weekStart } from '@/domain/time';
import { fmtH } from '@/lib/format';
import { usualDays } from '@/lib/staff-import';
import { badWeather } from '@/lib/bad-weather';
import { StaffImport } from './StaffImport';

export const dynamic = 'force-dynamic';

/** `w`: opened from that week of the roster, for a plan from Excel. Whoever leads a team has only that. */
export default async function StaffImportPage({ searchParams }: { searchParams: { w?: string } }) {
  const s = await requireSession('manager');
  const team = !hasRole(s.user, 'admin');
  const today = toISODate(new Date(), s.org.time_zone);
  const { rules } = sessionContext(s);
  const w = isoDate.safeParse(searchParams.w);
  const plan = w.success ? weekStart(w.data) : team ? weekStart(today) : null;
  return (
    <div>
      <PageHeader
        title={plan ? 'Wochenplan aus Excel' : 'Mitarbeiterliste einfügen'}
        subtitle={plan ? 'Eine Zeile je Person, eine Spalte für jeden Tag' : 'Alle auf einmal anlegen, aus Excel oder einer anderen Liste'}
        action={
          <Link href={plan ? `/admin/dienstplan?w=${plan}` : '/admin/mitarbeiter'} className="btn-ghost btn-sm">
            Zurück
          </Link>
        }
      />
      <StaffImport plan={plan} team={team} building={badWeather(s.org)} year={Number(today.slice(0, 4))} midMonth={!today.endsWith('-01')} weekly={fmtH(rules.normalWeeklyMinutes)} rules={rules} usual={{ byRoster: rules.defaultByRoster, workDays: usualDays(rules), weeklyMinutes: rules.normalWeeklyMinutes, dayHours: rules.defaultDayHours ?? null }} />
    </div>
  );
}
