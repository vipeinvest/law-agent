import Link from 'next/link';
import { requireSession, sessionContext } from '@/lib/auth';
import { PageHeader } from '@/components/ui';
import { fmtH } from '@/lib/format';
import { usualDays } from '@/lib/staff-import';
import { StaffImport } from './StaffImport';

export const dynamic = 'force-dynamic';

export default async function StaffImportPage() {
  const { rules } = sessionContext(await requireSession('admin'));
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
      <StaffImport weekly={fmtH(rules.normalWeeklyMinutes)} usual={{ byRoster: rules.defaultByRoster, workDays: usualDays(rules), weeklyMinutes: rules.normalWeeklyMinutes, dayHours: rules.defaultDayHours ?? null }} />
    </div>
  );
}
