import { getDb } from '@/db/client';
import { requireSession, sessionContext } from '@/lib/auth';
import { listUsers } from '@/lib/repo';
import { toISODate } from '@/domain/time';
import { DEFAULT_EMPLOYMENT } from '@/domain/types';
import { PageHeader } from '@/components/ui';
import { EmployeeForm } from '../EmployeeForm';

export const dynamic = 'force-dynamic';

export default async function NewEmployeePage() {
  const s = await requireSession('admin');
  const { rules } = sessionContext(s);
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const users = await listUsers(db, s.org.id);
  const managers = users.filter((u) => ['owner', 'admin', 'manager'].includes(u.role)).map((u) => ({ id: u.id, name: u.name }));
  return (
    <div>
      <PageHeader title="Mitarbeiter:in einladen" subtitle="Mit E-Mail-Adresse bekommt die Person eine Anleitung zum Anmelden, ohne stempelt sie am gemeinsamen Tablet" />
      <EmployeeForm
        initial={{ email: '', name: '', role: 'employee', personnelNo: '', managerId: '', active: true, employment: { ...DEFAULT_EMPLOYMENT, weeklyMinutes: rules.normalWeeklyMinutes, workDays: rules.defaultWorkDays, startDate: today, trackingStart: today } }}
        managers={managers}
        isOwner={s.user.role === 'owner'}
        selfId={s.user.id}
        questionnaire={!s.org.trial_ends_at}
      />
    </div>
  );
}
