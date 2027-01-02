import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { env } from '@/lib/env';
import { fmtDateTime } from '@/lib/format';
import { clockPeople, listTablets } from '@/lib/tablet';
import { Card, PageHeader } from '@/components/ui';
import { PinTable } from './PinTable';
import { Tablets } from './Tablets';
import { currentPlace } from '@/domain/places';
import { orgPlaces } from '@/lib/places';
import { PlacesProvider } from '@/components/places';

export const dynamic = 'force-dynamic';

export default async function TabletAdminPage() {
  const s = await requireSession('admin');
  const db = await getDb();
  const tz = s.org.time_zone;
  const tablets = await listTablets(db, s.org.id);
  const people = (await clockPeople(db, s.org)).map((p) => ({ id: p.user.id, name: p.label, hasEmail: !!p.user.email, since: p.pinSince ? fmtDateTime(p.pinSince, tz) : null }));
  return (
    <div className="space-y-4">
      <PageHeader title="Stempeluhr am Tablet" subtitle="Ein Gerät für alle: Name antippen, PIN eingeben, stempeln. Ohne E-Mail-Adresse und ohne eigenes Handy." />
      <Card title="Tablets">
        <PlacesProvider places={orgPlaces(s.org)}>
          <Tablets url={`${env.appUrl}/stempeluhr`} tablets={tablets.map((t) => ({ id: t.id, name: t.name, paired: !!t.paired_at, seen: t.last_seen_at ? fmtDateTime(t.last_seen_at, tz) : null, location: t.location && currentPlace(orgPlaces(s.org), t.location) }))} />
        </PlacesProvider>
      </Card>
      <Card title="PINs">
        <PinTable people={people} />
      </Card>
    </div>
  );
}
