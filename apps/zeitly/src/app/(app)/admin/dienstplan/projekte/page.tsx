import Link from 'next/link';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getDb } from '@/db/client';
import { peopleText } from '@/domain/staffing';
import { addDays, isoWeekKey, toISODate, weekStart } from '@/domain/time';
import { hasRole, requireSession } from '@/lib/auth';
import { fmtDate, fmtH, WEEKDAYS_SHORT } from '@/lib/format';
import { projectWeek, type ProjectShift } from '@/lib/project-week';
import { EmptyState, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

/** The roster of a week by project: who is where, and where nobody is. */
export default async function ProjectWeekPage({ searchParams }: { searchParams: { w?: string } }) {
  const s = await requireSession('manager');
  const today = toISODate(new Date(), s.org.time_zone);
  const monday = weekStart(/^\d{4}-\d{2}-\d{2}$/.test(searchParams.w ?? '') ? searchParams.w! : today);
  const { days, rows, gaps, short, unfilled } = await projectWeek(await getDb(), s, monday);
  const empty = rows.filter((r) => r.empty).length;
  const week = (w: string) => `/admin/dienstplan/projekte?w=${w}`;
  const shift = (x: ProjectShift) => {
    const missing = x.state === 'away' || x.state === 'open';
    const look = clsx('block rounded-lg border px-2 py-1.5 text-xs leading-snug [overflow-wrap:anywhere]', x.replace ? 'border-red-300 bg-red-50 text-red-900' : missing ? 'border-line bg-gray-50 text-muted' : x.state === 'draft' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-line bg-white');
    return (
      <Link key={x.id} href={`/admin/dienstplan?w=${monday}${x.replace ? `&ersatz=${x.id}` : ''}`} className={look}>
        <span className="block font-semibold tabular-nums">
          {x.start}–{x.end}
        </span>
        {x.state === 'open' ? (x.replace ? 'noch niemand' : 'niemand eingeteilt') : x.state === 'away' ? `${x.name} ${x.replace ? 'fällt aus' : 'nicht da'}` : x.name}
        {x.state === 'draft' && <span className="block">Entwurf</span>}
        {x.replace && <span className="block underline">Vertretung suchen</span>}
      </Link>
    );
  };
  return (
    <div>
      <PageHeader
        title={`Dienstplan nach Projekt, KW ${Number(isoWeekKey(monday).slice(-2))}`}
        subtitle={`${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))}`}
        action={
          <div className="flex items-center gap-1">
            <Link className="btn-ghost btn-sm" href={week(addDays(monday, -7))} aria-label="Vorige Woche">
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <Link className="btn-ghost btn-sm" href={week(weekStart(today))}>
              Diese Woche
            </Link>
            <Link className="btn-ghost btn-sm" href={week(addDays(monday, 7))} aria-label="Nächste Woche">
              <ChevronRight className="w-5 h-5" />
            </Link>
          </div>
        }
      />
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 mb-4 text-sm">
        <Link className="btn-ghost btn-sm border border-line" href={`/admin/dienstplan?w=${monday}`}>
          Nach Personen
        </Link>
        {rows.length > 0 && (
          <p className={gaps ? 'font-medium text-red-700' : empty || unfilled || short ? 'font-medium text-amber-800' : 'text-muted'} data-testid="project-gaps">
            {[
              gaps === 0 && !unfilled && short ? null : gaps === 0 ? (unfilled ? (unfilled === 1 ? 'Eine Schicht ist nicht besetzt.' : `${unfilled} Schichten sind nicht besetzt.`) : rows.length > empty && 'Alle geplanten Schichten sind besetzt.') : gaps === 1 ? 'Zu einer Schicht kommt niemand.' : `Zu ${gaps} Schichten kommt niemand.`,
              short > 0 && `${short === 1 ? 'An einer Stelle' : `An ${short} Stellen`} ist die Mindestbesetzung noch nicht geplant.`,
              empty > 0 && `Auf ${empty === 1 ? 'einem Projekt' : `${empty} Projekten`} ist noch niemand eingeteilt.`,
            ]
              .filter(Boolean)
              .join(' ')}
          </p>
        )}
      </div>
      {rows.length === 0 ? (
        <EmptyState title="Keine Schichten auf Projekten" text="Gib bei einer Schicht das Projekt an, dann siehst du hier, wer in dieser Woche wo ist." />
      ) : (
        <ul className="space-y-3">
          {rows.map((r) => (
            <li key={r.id} className="card p-4" data-testid="project-week">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <h2 className="font-semibold">{r.name}</h2>
                  <p className="text-xs text-muted">{[r.code, r.customer].filter(Boolean).join(', ')}</p>
                </div>
                <p className="shrink-0 text-right text-sm tabular-nums">
                  {fmtH(r.minutes)} eingeteilt
                  {/* some work only comes every few weeks, so a little more says nothing */}
                  {r.perWeek !== null && <span className={clsx('block text-xs', r.minutes > r.perWeek * 1.1 ? 'font-medium text-amber-800' : 'text-muted')}>rund {fmtH(r.perWeek)} pro Woche kalkuliert</span>}
                </p>
              </div>
              {r.empty ? (
                <p className="mt-2 text-sm font-medium text-amber-800">In dieser Woche ist niemand eingeteilt.</p>
              ) : (
                <div className="mt-3 grid gap-2 md:grid-cols-7">
                  {days.map((d, i) => (
                    <div key={d} className={clsx('min-w-0 max-md:flex max-md:gap-3', !r.days[d].length && !r.short[d].length && 'max-md:hidden')}>
                      <p className={clsx('text-xs max-md:w-14 max-md:shrink-0 max-md:pt-1.5 md:mb-1', d === today ? 'font-semibold text-brand' : 'text-muted')}>
                        {WEEKDAYS_SHORT[i]} {fmtDate(d, { year: false })}
                      </p>
                      <div className="space-y-1 min-w-0 max-md:flex-1">
                        {r.days[d].map(shift)}
                        {r.short[d].map((g) => (
                          <Link key={`${g.start} ${g.end} ${g.ruleId}`} href={`/admin/dienstplan?w=${monday}`} className="block rounded-lg border border-amber-300 bg-amber-50 text-amber-900 px-2 py-1.5 text-xs leading-snug" data-testid="project-short">
                            <span className="block font-semibold tabular-nums">
                              {g.start}–{g.end}
                            </span>
                            {peopleText(g.missing, g.qualification)} {g.missing === 1 ? 'fehlt' : 'fehlen'}
                          </Link>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {!hasRole(s.user, 'admin') && rows.length > 0 && <p className="mt-3 text-xs text-muted">Hier stehen deine Leute und wer aus anderen Teams zu dir kommt. Auf einem Projekt können noch weitere eingeteilt sein.</p>}
    </div>
  );
}
