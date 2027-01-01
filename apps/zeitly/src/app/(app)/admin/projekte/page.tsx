import Link from 'next/link';
import { getDb } from '@/db/client';
import { addDays, monthRange, toISODate } from '@/domain/time';
import { secondName } from '@/domain/project-label';
import { hasRole, requireSession } from '@/lib/auth';
import { fmtEuro, fmtH, fmtMonth } from '@/lib/format';
import { prevMonth } from '@/lib/period';
import { billableMonths, costlyProjects, NO_PROJECT, projectsFor, projectProgress, projectTotals, tightBudgets, usedOf, type ProjectTotal, type RatedProject } from '@/lib/project-report';
import { staffProjects, usualRate } from '@/lib/staff-projects';
import { openSlips, workSlips } from '@/lib/work-slips';
import { EmptyState, PageHeader } from '@/components/ui';
import { Budget, ProjectsTable, type Used } from './ProjectsTable';
import { SlipRule } from './SlipRule';
import { StaffProjects } from './StaffProjects';
import { TightBudgets } from './TightBudgets';

export const dynamic = 'force-dynamic';
const NOTHING: ProjectTotal = { minutes: 0, cost: 0, unrated: 0 };

export default async function ProjectsPage() {
  const s = await requireSession('manager');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const [now, before] = [monthRange(y, m), monthRange(...prevMonth(y, m))];
  const { projects, only } = await projectsFor(db, s);
  const [hours, last] = [await projectTotals(db, s.org, now.from, now.to, only, projects), await projectTotals(db, s.org, before.from, before.to, only, projects)];
  const progress = await projectProgress(db, s.org, projects);
  const tight = <TightBudgets projects={tightBudgets(projects, progress)} />;
  if (!hasRole(s.user, 'admin')) return <TeamProjects tight={tight} projects={projects.filter((p) => p.active || hours[p.id] || last[p.id]).map((p) => ({ id: p.id, code: p.code, name: p.name, customer: p.customer, planned: p.plannedMinutes, budget: p.budgetMinutes, progress: usedOf(progress[p.id]), now: hours[p.id]?.minutes ?? 0, before: last[p.id]?.minutes ?? 0 }))} />;
  // a company that books no projects at all has nothing to sort out
  const booked = Object.keys({ ...hours, ...last }).some((k) => k !== NO_PROJECT);
  const loose = booked ? [{ range: before, minutes: last[NO_PROJECT]?.minutes ?? 0 }, { range: now, minutes: hours[NO_PROJECT]?.minutes ?? 0 }].filter((x) => x.minutes > 0) : [];
  // the price of a month says nothing about a month that is not over
  const month = (p: RatedProject, { billed = null, ...t } = NOTHING, over = true) => ({ ...t, left: billed !== null && t.cost > 0 && !t.unrated && (over || p.monthlyPrice === null) ? billed - t.cost : null });
  const costly = costlyProjects(projects, last);
  const shares = await billableMonths(db, s.org, `${addDays(now.from, -150).slice(0, 7)}-01`, now.to, projects);
  const lastMonth = fmtMonth(...prevMonth(y, m));
  return (
    <div>
      <PageHeader title="Projekte & Kostenstellen" subtitle="Stunden je Projekt, als Nachweis für die Rechnung an deine Kunden und für die Buchhaltung" />
      {loose.length > 0 && (
        <div className="card p-4 mb-4 text-sm">
          <p className="font-semibold">Stunden ohne Projekt</p>
          <ul className="mt-1 space-y-1">
            {loose.map(({ range, minutes }) => (
              <li key={range.from}>
                <Link className="text-brand font-medium hover:underline" href={`/admin/projekte/${NO_PROJECT}?von=${range.from}&bis=${range.to}`}>
                  {fmtMonth(Number(range.from.slice(0, 4)), Number(range.from.slice(5, 7)))}: {fmtH(minutes)} ansehen und zuordnen
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      {tight}
      {costly.length > 0 && (
        <div className="card p-4 mb-4 text-sm" data-testid="costly-projects">
          <p className="font-semibold">{lastMonth}: {costly.length === 1 ? 'Ein Projekt hat' : `${costly.length} Projekte haben`} mehr gekostet als gedacht</p>
          <ul className="mt-1 divide-y divide-line">
            {costly.slice(0, 5).map((p) => (
              <li key={p.id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
                <Link className="min-w-0 text-brand font-medium hover:underline [overflow-wrap:anywhere]" href={`/admin/projekte/${p.id}?von=${before.from}&bis=${before.to}`}>
                  {p.name}
                </Link>
                <span className="tabular-nums">{[p.loss > 0 && `${fmtEuro(p.loss)} Verlust`, p.beyond > 0 && `${fmtH(p.beyond)} mehr als kalkuliert`].filter(Boolean).join(', ')}</span>
              </li>
            ))}
          </ul>
          {costly.length > 5 && <p className="mt-1 text-muted">und {costly.length - 5} weitere in der Liste</p>}
        </div>
      )}
      <ProjectsTable projects={projects.map((p) => ({ id: p.id, code: p.code, name: p.name, customer: p.customer, costCenter: p.cost_center, color: p.color, billable: p.billable, active: p.active, rate: p.rate, helperRate: p.helperRate, travelRate: p.travelRate, byGroup: p.byGroup, monthlyPrice: p.monthlyPrice, plannedMinutes: p.plannedMinutes, fixedPrice: p.fixedPrice, budgetMinutes: p.budgetMinutes, priorMinutes: p.priorMinutes, progress: usedOf(progress[p.id]), now: month(p, hours[p.id], false), before: month(p, last[p.id]) }))} />
      {shares.length > 0 && (
        <section className="card p-4 sm:p-5 mt-4" data-testid="billable-share">
          <h2 className="font-semibold">Verrechenbare Zeit</h2>
          <p className="mt-1 text-sm text-muted">So viel der Arbeitszeit ging auf verrechenbare Projekte. Gezählt werden alle, die in dem Monat an einem gearbeitet haben.</p>
          <ul className="mt-3 space-y-2 text-sm">
            {[...shares].reverse().map((x) => (
              <li key={x.month} className="grid grid-cols-[8.5rem_3rem_1fr] items-center gap-x-3">
                <span>{fmtMonth(Number(x.month.slice(0, 4)), Number(x.month.slice(5)))}</span>
                <span className="font-semibold tabular-nums text-right">{Math.round((x.billable / x.total) * 100)} %</span>
                <span className="min-w-0">
                  <span aria-hidden className="block h-2 rounded-full bg-line overflow-hidden">
                    <span className="block h-full bg-brand" style={{ width: `${(x.billable / x.total) * 100}%` }} />
                  </span>
                  <span className="block mt-0.5 text-xs text-muted tabular-nums">{fmtH(x.billable)} von {fmtH(x.total)}</span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <SlipRule on={workSlips(s.org)} open={await openSlips(db, s.org.id)} />
      <StaffProjects allowed={staffProjects(s.org)} rate={usualRate(s.org)} open={projects.filter((p) => p.active).length} />
    </div>
  );
}

/** For whoever leads a team: the hours of the own people, without rates and without changing projects. */
function TeamProjects({ projects, tight }: { tight: React.ReactNode; projects: Array<{ budget: number | null; progress: Used | null; id: string; code: string; name: string; customer: string | null; planned: number | null; now: number; before: number }> }) {
  return (
    <div>
      <PageHeader title="Projekte & Kostenstellen" subtitle="Stunden deiner Leute je Projekt, als Nachweis für den Kunden zum Unterschreiben" />
      {tight}
      {projects.length ? (
        <ul className="card divide-y divide-line text-sm">
          {projects.map((p) => (
            <li key={p.id}>
              <Link href={`/admin/projekte/${p.id}`} className="flex items-start justify-between gap-3 p-4 hover:bg-paper">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-muted">{[secondName(p), p.customer].filter(Boolean).join(', ')}</span>
                  {p.progress && <span className="block mt-1"><Budget u={p.progress} total={p.budget!} /><span className="block text-xs text-muted">alle Teams zusammen, seit Beginn</span></span>}
                </span>
                <span className="shrink-0 text-right tabular-nums">
                  {fmtH(p.now)}
                  {p.planned !== null && <span className="block text-xs text-muted">kalkuliert {fmtH(p.planned)} im Monat</span>}
                  <span className="block text-xs text-muted">Vormonat {fmtH(p.before)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <EmptyState title="Noch keine Projekte" text="Projekte legt ein Admin an. Danach kann dein Team Stunden darauf buchen." />
      )}
    </div>
  );
}
