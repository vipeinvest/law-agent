import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { listAvailability } from '@/lib/availability';
import { toISODate } from '@/domain/time';
import { AvailabilityEditor } from '@/components/AvailabilityEditor';
import { Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function AvailabilityPage() {
  const s = await requireSession();
  const today = toISODate(new Date(), s.org.time_zone);
  const items = (await listAvailability(await getDb(), s.org.id, [s.user.id], today, '9999-12-31'))[s.user.id] ?? [];
  return (
    <div className="max-w-xl">
      <PageHeader title="Verfügbarkeit" subtitle="Wann du nicht kannst und wann du gern arbeitest" />
      <Card>
        <AvailabilityEditor items={items} today={today} />
      </Card>
      <p className="text-sm text-muted mt-3">Wer den Dienstplan macht, sieht das beim Planen. Es ist ein Wunsch und kein Urlaub: Für freie Tage beantrage bitte eine Abwesenheit. Einen Grund brauchst du nicht zu nennen.</p>
    </div>
  );
}
