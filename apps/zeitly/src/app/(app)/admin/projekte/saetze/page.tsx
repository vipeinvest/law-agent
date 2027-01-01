import Link from 'next/link';
import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { listRateGroups, peopleForRates } from '@/lib/rate-groups';
import { PageHeader } from '@/components/ui';
import { RateGroups } from './RateGroups';

export const dynamic = 'force-dynamic';

export default async function RatesPage() {
  const s = await requireSession('admin');
  const db = await getDb();
  return (
    <div>
      <PageHeader
        title="Stundensätze je Gruppe"
        subtitle="Was der Kunde für eine Stunde bezahlt, je nachdem, wer sie gearbeitet hat"
        action={
          <Link className="btn-ghost btn-sm" href="/admin/projekte">
            Alle Projekte
          </Link>
        }
      />
      <RateGroups groups={await listRateGroups(db, s.org.id)} people={await peopleForRates(db, s.org.id)} />
    </div>
  );
}
