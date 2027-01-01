import Link from 'next/link';
import { getDb } from '@/db/client';
import { monthRange, toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { fmtH, fmtMonth } from '@/lib/format';
import { prevMonth } from '@/lib/period';
import { amountOf, NO_PROJECT, projectTotals, ratedProjects, type ProjectTotal } from '@/lib/project-report';
import { PageHeader } from '@/components/ui';
import { ProjectsTable } from './ProjectsTable';

export const dynamic = 'force-dynamic';
const NOTHING: ProjectTotal = { minutes: 0, cost: 0, unrated: 0 };

export default async function ProjectsPage() {
  const s = await requireSession('admin');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const [now, before] = [monthRange(y, m), monthRange(...prevMonth(y, m))];
  const [projects, hours, last] = [await ratedProjects(db, s.org.id), await projectTotals(db, s.org, now.from, now.to), await projectTotals(db, s.org, before.from, before.to)];
  // a company that books no projects at all has nothing to sort out
  const booked = Object.keys({ ...hours, ...last }).some((k) => k !== NO_PROJECT);
  const loose = booked ? [{ range: before, minutes: last[NO_PROJECT]?.minutes ?? 0 }, { range: now, minutes: hours[NO_PROJECT]?.minutes ?? 0 }].filter((x) => x.minutes > 0) : [];
  const month = (t = NOTHING, rate: number | null) => ({ ...t, left: rate !== null && t.cost > 0 && !t.unrated ? amountOf(t.minutes, rate) - t.cost : null });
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
      <ProjectsTable projects={projects.map((p) => ({ id: p.id, code: p.code, name: p.name, customer: p.customer, costCenter: p.cost_center, color: p.color, billable: p.billable, active: p.active, rate: p.rate, now: month(hours[p.id], p.rate), before: month(last[p.id], p.rate) }))} />
    </div>
  );
}
