import { redirect } from 'next/navigation';
import { requireSession } from '@/lib/auth';
import { canDistribute, kindsOf, LIMITS } from '@/lib/documents';
import { toISODate } from '@/domain/time';
import { prevMonth } from '@/lib/period';
import { PageHeader } from '@/components/ui';
import { Distribute } from './Distribute';

export const dynamic = 'force-dynamic';

export default async function DistributePage() {
  const s = await requireSession();
  if (!canDistribute(s.user)) redirect('/admin');
  const today = toISODate(new Date(), s.org.time_zone);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  // payslips are ready at the end of the month or in the first half of the next
  const [year, month] = Number(today.slice(8)) <= 15 ? prevMonth(y, m) : [y, m];
  return (
    <div>
      <PageHeader title="Dokumente verteilen" subtitle="Hochladen, Zuordnung prüfen, verteilen" />
      <Distribute kinds={kindsOf(s.user)} year={year} month={month} maxBytes={LIMITS.bytes} />
    </div>
  );
}
