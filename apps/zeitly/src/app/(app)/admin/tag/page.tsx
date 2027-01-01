import type { Metadata } from 'next';
import { getDb } from '@/db/client';
import { ReadAfterTrial } from '@/components/after-trial';
import { PlacesProvider } from '@/components/places';
import { EmptyState, PageHeader } from '@/components/ui';
import { isoDate } from '@/domain/fields';
import { toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { crewDay } from '@/lib/crew-day';
import { orgPlaces } from '@/lib/places';
import { listProjects } from '@/lib/repo';
import { CrewDayForm } from './CrewDayForm';

export const metadata: Metadata = { title: 'Tag für mehrere eintragen' };
export const dynamic = 'force-dynamic';

/** One day on site, entered once for everybody who was there. */
export default async function CrewDayPage({ searchParams }: { searchParams: { d?: string } }) {
  const s = await requireSession('manager');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const asked = isoDate.safeParse(searchParams.d);
  const date = asked.success && asked.data <= today ? asked.data : today;
  const [{ people, before }, projects] = [await crewDay(db, s, date), await listProjects(db, s.org.id)];
  return (
    <div>
      <PageHeader title="Tag für mehrere eintragen" subtitle="Einmal eingeben, was die Partie gemacht hat. Jede Person bekommt ihre eigenen Buchungen, die du danach einzeln ändern kannst." />
      {people.length ? (
        <PlacesProvider places={orgPlaces(s.org)}>
          <ReadAfterTrial>
            <CrewDayForm key={date} date={date} today={today} people={people} before={before} projects={projects.map(({ id, code, name }) => ({ id, code, name }))} />
          </ReadAfterTrial>
        </PlacesProvider>
      ) : (
        <EmptyState title="Noch niemand im Team" text="Sobald jemand im Team Arbeitszeit erfasst, kannst du hier einen Tag für mehrere eintragen." />
      )}
    </div>
  );
}
