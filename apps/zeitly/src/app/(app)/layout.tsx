import type { ReactNode } from 'react';
import { headers } from 'next/headers';
import { requireSession, isManagerOrAbove, sessionContext } from '@/lib/auth';
import { getDb } from '@/db/client';
import { hasSeveralAccounts } from '@/lib/firms';
import { waitingCount } from '@/lib/team';
import { ROLE_LABELS } from '@/lib/format';
import { BrandMark, ThemeStyle } from '@/components/theme';
import { BottomNav, SideNav, TopBar } from '@/components/nav';
import { AccountGuard } from '@/components/AccountGuard';
import { adminNav, employeeNav, type EdgeLink } from '@/components/nav-items';
import { PwaRegister } from '@/components/pwa';
import { TrialBanner } from '@/components/TrialBanner';
import { QueuePanel } from '@/components/QueuePanel';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const s = await requireSession();
  const { theme } = sessionContext(s);
  const pathname = headers().get('x-pathname') || '';
  const manager = isManagerOrAbove(s.user) || s.user.role === 'payroll';
  const inAdmin = pathname.startsWith('/admin') || (manager && pathname.startsWith('/firmen'));
  const pending = manager ? await waitingCount(await getDb(), s.user) : 0;
  const office = s.user.role === 'payroll'; // reads and exports only, has no times of its own
  const items = (inAdmin || office) && manager ? adminNav(s.user.role, pending) : employeeNav();
  const several = await hasSeveralAccounts(await getDb(), s);
  const switchTo = office ? undefined : manager ? (inAdmin ? { href: '/app', label: 'Meine Zeiten' } : { href: '/admin', label: 'Team & Verwaltung' }) : undefined;
  const edge: EdgeLink[] = [...(switchTo ? [{ ...switchTo, icon: 'clock' as const }] : []), ...(several ? [{ href: '/firmen', label: 'Meine Firmen', icon: 'firms' as const }] : [])];
  const brand = <BrandMark theme={theme} orgName={s.org.theme?.appName || s.org.name} size="sm" />;
  return (
    <div className="min-h-dvh flex">
      <ThemeStyle theme={theme} />
      <SideNav items={items} brand={brand} user={{ name: s.user.name, email: s.user.email ?? '', roleLabel: `${ROLE_LABELS[s.user.role]} · ${s.org.name}` }} edge={edge} />
      <div className="flex-1 min-w-0 flex flex-col">
        <TopBar brand={brand} right={switchTo ? <a href={switchTo.href} className="text-xs font-semibold text-brand">{switchTo.label}</a> : undefined} />
        <main className="flex-1 w-full max-w-5xl mx-auto p-4 sm:p-6 pb-24 md:pb-8">
          <AccountGuard account={s.user.id} firm={s.org.name} />
          <QueuePanel userId={s.user.id} timeZone={s.org.time_zone} />
          <TrialBanner org={s.org} user={s.user} />
          {children}
        </main>
      </div>
      <BottomNav items={items} more={inAdmin && manager} edge={edge} />
      <PwaRegister userId={s.user.id} />
    </div>
  );
}
