import Link from 'next/link';
import { requireSession, sessionContext } from '@/lib/auth';
import { PageHeader } from '@/components/ui';
import { toISODate } from '@/domain/time';
import { fmtH } from '@/lib/format';
import { usualDays } from '@/lib/staff-import';
import { badWeather } from '@/lib/bad-weather';
import { StaffImport } from './StaffImport';

export const dynamic = 'force-dynamic';

export default async function StaffImportPage() {
  const s = await requireSession('admin');
  const { rules } = sessionContext(s);
  return (
    <div>
      <PageHeader
        title="Mitarbeiterliste einfügen"
        subtitle="Alle auf einmal anlegen, aus Excel oder einer anderen Liste"
        action={
          <Link href="/admin/mitarbeiter" className="btn-ghost btn-sm">
            Zurück
          </Link>
        }
      />
      <StaffImport building={badWeather(s.org)} year={Number(toISODate(new Date(), s.org.time_zone).slice(0, 4))} midMonth={!toISODate(new Date(), s.org.time_zone).endsWith('-01')} weekly={fmtH(rules.normalWeeklyMinutes)} rules={rules} usual={{ byRoster: rules.defaultByRoster, workDays: usualDays(rules), weeklyMinutes: rules.normalWeeklyMinutes, dayHours: rules.defaultDayHours ?? null }} />
    </div>
  );
}
