import type { Metadata } from 'next';
import { getDb } from '@/db/client';
import { getSession } from '@/lib/auth';
import { DEFAULT_THEME, orgTheme } from '@/lib/org';
import { currentTablet, tabletPeople } from '@/lib/tablet';
import { ThemeStyle } from '@/components/theme';
import { PairForm } from './PairForm';
import { TabletClock } from './TabletClock';

export const metadata: Metadata = { title: 'Stempeluhr', manifest: '/stempeluhr.webmanifest', appleWebApp: { capable: true, title: 'Stempeluhr' } };
export const dynamic = 'force-dynamic';

/** The clock on a tablet that the whole team uses. Nobody signs in here; the device itself is connected to the company. */
export default async function TabletPage() {
  const t = await currentTablet();
  if (!t) {
    const session = await getSession();
    return (
      <>
        <ThemeStyle theme={DEFAULT_THEME} />
        <PairForm signedIn={session?.user.name ?? null} />
      </>
    );
  }
  const people = (await tabletPeople(await getDb(), t.org)).map((p) => ({ id: p.user.id, name: p.label }));
  return (
    <>
      <ThemeStyle theme={orgTheme(t.org)} />
      <TabletClock people={people} orgName={t.org.name} tabletName={t.name} timeZone={t.org.time_zone} now={new Date().toISOString()} />
    </>
  );
}
