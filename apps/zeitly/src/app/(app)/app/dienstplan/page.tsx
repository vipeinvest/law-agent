import Link from 'next/link';
import { notFound } from 'next/navigation';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getDb } from '@/db/client';
import { placeText, saysPlace } from '@/domain/places';
import { addDays, isoWeekKey, toISODate, weekStart } from '@/domain/time';
import { getT } from '@/i18n/server';
import { requireSession } from '@/lib/auth';
import { fmtDate } from '@/lib/format';
import { orgPlaces } from '@/lib/places';
import { showsTeamRoster, teamWeek } from '@/lib/team-roster';
import { Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function TeamRosterPage({ searchParams }: { searchParams: { w?: string } }) {
  const s = await requireSession();
  const db = await getDb();
  if (!(await showsTeamRoster(db, s.org, s.user))) notFound();
  const t = await getT(s.user);
  const today = toISODate(new Date(), s.org.time_zone);
  const { monday, days } = await teamWeek(db, s.org, s.user, /^\d{4}-\d{2}-\d{2}$/.test(searchParams.w ?? '') ? searchParams.w! : today);
  const planned = days.filter((d) => d.shifts.length + d.oncall.length);
  const usual = orgPlaces(s.org).standard;
  return (
    <div className="max-w-xl">
      <PageHeader
        title={t('Dienstplan des Teams')}
        subtitle={`${t('Woche {n}', { n: isoWeekKey(monday).slice(6) })}, ${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))}`}
        action={
          <div className="flex items-center gap-1">
            {monday > weekStart(today) && (
              <Link className="btn-ghost btn-sm" href={`/app/dienstplan?w=${addDays(monday, -7)}`} aria-label={t('Vorige Woche')}>
                <ChevronLeft className="w-5 h-5" />
              </Link>
            )}
            <Link className="btn-ghost btn-sm" href={`/app/dienstplan?w=${addDays(monday, 7)}`} aria-label={t('Nächste Woche')}>
              <ChevronRight className="w-5 h-5" />
            </Link>
          </div>
        }
      />
      {planned.length === 0 && <p className="text-sm text-muted">{t('Für diese Woche ist noch kein Dienstplan veröffentlicht.')}</p>}
      <div className="space-y-3" data-testid="team-roster">
        {planned.map((d) => (
          <Card key={d.date} title={`${fmtDate(d.date, { weekday: true }, t)}${d.date === today ? ` · ${t('Heute')}` : ''}`}>
            <ul className="text-sm divide-y divide-line">
              {d.shifts.map((x) => (
                <li key={x.id} className={clsx('flex flex-wrap items-baseline gap-x-3 py-2', x.own && 'font-semibold text-brand')}>
                  <span className="tabular-nums w-24 shrink-0">{x.start}–{x.end}</span>
                  <span className="min-w-0 flex-1">
                    {x.own ? t('Du') : x.name}
                    {saysPlace(x.location, !!x.project, usual) && <span className={x.own ? 'font-normal' : 'text-muted'}> · {placeText(x.location, t)}</span>}
                    {x.project && <span className={x.own ? 'font-normal' : 'text-muted'}> · {x.project}</span>}
                  </span>
                </li>
              ))}
              {d.oncall.map((x) => (
                <li key={x.id} className={clsx('flex flex-wrap items-baseline gap-x-3 py-2', x.own && 'font-semibold text-brand')}>
                  <span className="tabular-nums w-24 shrink-0">{x.start}–{x.end}</span>
                  <span className="min-w-0 flex-1">
                    {x.own ? t('Du') : x.name} <span className={x.own ? 'font-normal' : 'text-muted'}>· {t('Rufbereitschaft')}{x.start === x.end && ' (24 h)'}</span>
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        ))}
      </div>
    </div>
  );
}
