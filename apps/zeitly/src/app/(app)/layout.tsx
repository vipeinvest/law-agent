import type { ReactNode } from 'react';
import { AfterTrial } from '@/components/after-trial';
import { ProjectChoice } from '@/components/ProjectSelect';
import { mayAddProject, recentProjects } from '@/lib/staff-projects';
import { trialOf } from '@/lib/trial';
import { headers } from 'next/headers';
import { requireSession, isManagerOrAbove, sessionContext } from '@/lib/auth';
import { getDb } from '@/db/client';
import { hasSeveralAccounts } from '@/lib/firms';
import { waitingCount } from '@/lib/team';
import { ROLE_LABELS } from '@/lib/format';
import { I18nProvider } from '@/i18n/client';
import { de, makeT, tk } from '@/i18n/core';
import { loadDict } from '@/i18n/load';
import { langOf } from '@/i18n/server';
import { BrandMark, ThemeStyle } from '@/components/theme';
import { BottomNav, SideNav, TopBar } from '@/components/nav';
import { AccountGuard } from '@/components/AccountGuard';
import { adminNav, employeeNav, type EdgeLink } from '@/components/nav-items';
import { PwaRegister } from '@/components/pwa';
import { ClosingBanner } from '@/components/ClosingBanner';
import { TrialBanner } from '@/components/TrialBanner';
import { QueuePanel } from '@/components/QueuePanel';

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const s = await requireSession();
  const { theme } = sessionContext(s);
  const pathname = headers().get('x-pathname') || '';
  const manager = isManagerOrAbove(s.user) || s.user.role === 'payroll';
  const inAdmin = pathname.startsWith('/admin') || (manager && pathname.startsWith('/firmen'));
  // the office stays German; everything for one's own times is in the own language
  const lang = langOf(s.user);
  const dict = await loadDict(lang);
  const t = inAdmin ? de : makeT(lang, dict);
  const pending = manager ? await waitingCount(await getDb(), s.user) : 0;
  const office = s.user.role === 'payroll'; // reads and exports only, has no times of its own
  const recent = inAdmin || office ? [] : await recentProjects(await getDb(), s.user.id);
  const items = (inAdmin || office) && manager ? adminNav(s.user.role, pending) : employeeNav();
  const several = office || (await hasSeveralAccounts(await getDb(), s));
  const switchTo = office ? undefined : manager ? (inAdmin ? { href: '/app', label: 'Meine Zeiten' } : { href: '/admin', label: tk('Team & Verwaltung') }) : undefined;
  const edge: EdgeLink[] = [...(switchTo ? [{ ...switchTo, icon: 'clock' as const }] : []), ...(several ? [{ href: '/firmen', label: tk('Meine Firmen'), icon: 'firms' as const }] : [])];
  const brand = <BrandMark theme={theme} orgName={s.org.theme?.appName || s.org.name} size="sm" />;
  return (
    <I18nProvider lang={lang} dict={dict} office={manager}>
      <div className="min-h-dvh flex">
        <ThemeStyle theme={theme} />
        <SideNav items={items} brand={brand} user={{ name: s.user.name, email: s.user.email ?? '', roleLabel: `${t(ROLE_LABELS[s.user.role])} · ${s.org.name}` }} edge={edge} />
        <div className="flex-1 min-w-0 flex flex-col">
          <TopBar brand={brand} right={switchTo ? <a href={switchTo.href} className="text-xs font-semibold text-brand">{t(switchTo.label)}</a> : undefined} />
          <main className="flex-1 w-full max-w-5xl mx-auto p-4 sm:p-6 pb-24 lg:pb-8">
            <AccountGuard account={s.user.id} firm={s.org.name} />
            <QueuePanel userId={s.user.id} timeZone={s.org.time_zone} />
            <ClosingBanner org={s.org} user={s.user} t={t} />
            <TrialBanner org={s.org} user={s.user} t={t} />
            <AfterTrial over={!!trialOf(s.org)?.over}>
              <ProjectChoice mayAdd={mayAddProject(s.org, s.user)} recent={recent}>{children}</ProjectChoice>
            </AfterTrial>
          </main>
        </div>
        <BottomNav items={items} more={inAdmin && manager} edge={edge} />
        <PwaRegister userId={s.user.id} />
      </div>
    </I18nProvider>
  );
}
