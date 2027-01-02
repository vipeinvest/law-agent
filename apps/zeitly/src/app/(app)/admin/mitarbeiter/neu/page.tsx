import { getDb } from '@/db/client';
import { requireSession, sessionContext } from '@/lib/auth';
import { listDepartments } from '@/lib/departments';
import { listUsers } from '@/lib/repo';
import { usualDayHours } from '@/domain/day-hours';
import { toISODate } from '@/domain/time';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import { PageHeader } from '@/components/ui';
import { EmployeeForm } from '../EmployeeForm';
import { ReadAfterTrial } from '@/components/after-trial';

export const dynamic = 'force-dynamic';

export default async function NewEmployeePage({ searchParams }: { searchParams: { rolle?: string } }) {
  const office = searchParams.rolle === 'payroll';
  const s = await requireSession('admin');
  const { rules } = sessionContext(s);
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const users = await listUsers(db, s.org.id);
  const managers = users.filter((u) => ['owner', 'admin', 'manager'].includes(u.role)).map((u) => ({ id: u.id, name: u.name }));
  return (
    <div>
      <PageHeader title={office ? 'Zugang für die Lohnverrechnung' : 'Person anlegen'} subtitle={office ? 'Diese Person sieht Zeiten und Exporte aller Mitarbeiter:innen, ändert aber nichts. Sie stempelt nicht und steht in keiner Auswertung.' : 'Mit E-Mail-Adresse bekommt die Person eine Anleitung zum Anmelden, ohne stempelt sie am gemeinsamen Tablet'} />
      <ReadAfterTrial>
        <EmployeeForm
          initial={{ email: office ? (s.org.payroll_email ?? '') : '', name: '', role: office ? 'payroll' : 'employee', personnelNo: '', phone: '', managerId: '', departmentId: '', lang: '', active: true, employment: { ...DEFAULT_EMPLOYMENT, weeklyMinutes: rules.normalWeeklyMinutes, workDays: rules.defaultWorkDays, dailyPattern: usualDayHours(rules, { weeklyMinutes: rules.normalWeeklyMinutes, workDays: rules.defaultWorkDays, targetMode: rules.defaultByRoster ? 'plan' : undefined }), ...(rules.defaultByRoster && !office ? { targetMode: 'plan' as const } : {}), startDate: today, trackingStart: today, ...(office ? { recordsTime: false } : {}) } }}
          managers={managers}
          departments={await listDepartments(db, s.org.id)}
          isOwner={s.user.role === 'owner'}
          selfId={s.user.id}
          questionnaire={!s.org.trial_ends_at}
          usual={{ weeklyMinutes: rules.normalWeeklyMinutes, workDays: rules.defaultWorkDays, dayHours: rules.defaultDayHours }}
          settlesOvertime={!!rules.overtimeAccount}
          paysHolidays={!!rules.holidayPayFrom}
          rules={rules}
        />
      </ReadAfterTrial>
    </div>
  );
}
