import Link from 'next/link';
import { getDb } from '@/db/client';
import { Card, EmptyState, PageHeader } from '@/components/ui';
import { addDays, toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { listUsers } from '@/lib/repo';
import { missingDetails, needsNumber, withoutRate } from '@/lib/staff-details';
import { DetailsTable } from './DetailsTable';
import { RateTable } from './RateTable';

export const dynamic = 'force-dynamic';

export default async function DetailsPage({ searchParams }: { searchParams: { satz?: string } }) {
  const s = await requireSession('admin');
  const db = await getDb();
  if (searchParams.satz) {
    const [from, to] = searchParams.satz.split('_');
    const day = /^20\d{2}-(0[1-9]|1[0-2])-\d{2}$/;
    const { people: open, owners } = await withoutRate(db, s, day.test(from) && day.test(to ?? '') && from <= to && to <= addDays(from, 31) ? { from, to } : undefined);
    return (
      <div>
        <PageHeader title="Kostensätze eintragen" subtitle="Was eine Stunde kostet, samt Lohnnebenkosten. Nur Admin und Inhaber sehen das." />
        <Card>{open.length ? <RateTable people={open} /> : <EmptyState title={owners.length ? 'Für alle eingetragen, die du ändern kannst' : 'Alles eingetragen'} text="Ändern kannst du einen Satz in den Stammdaten der Person." action={<Link className="btn-primary btn-sm" href="/admin/kosten">Zu den Kosten</Link>} />}</Card>
        {owners.length > 0 && <p className="text-sm text-muted mt-3">Ohne Kostensatz: {owners.join(', ')}. Inhaber-Konten können nur Inhaber:innen ändern.</p>}
      </div>
    );
  }
  const people = await missingDetails(db, s);
  const owners = s.user.role === 'owner' ? [] : (await listUsers(db, s.org.id)).filter((u) => u.role === 'owner' && needsNumber(u));
  return (
    <div>
      <PageHeader title="Angaben ergänzen" subtitle="Personalnummern für den Lohn-Export und offener Urlaub, für alle auf einmal" />
      <Card>{people.length ? <DetailsTable people={people} month={toISODate(new Date(), s.org.time_zone).slice(0, 7)} /> : <EmptyState title="Alles eingetragen" text={owners.length ? 'Bei allen, die du ändern kannst.' : 'Jede Person hat eine Personalnummer und einen Urlaubsstand.'} />}</Card>
      {owners.length > 0 && <p className="text-sm text-muted mt-3">Ohne Personalnummer: {owners.map((u) => u.name).join(', ')}. Inhaber-Konten können nur Inhaber:innen ändern.</p>}
    </div>
  );
}
