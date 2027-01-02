import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { AbsenceRowActions } from '@/app/(app)/app/abwesenheiten/AbsenceForm';
import { ReadAfterTrial } from '@/components/after-trial';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { getDb } from '@/db/client';
import { BAD_WEATHER_MINUTES } from '@/domain/bad-weather';
import { isoDate } from '@/domain/fields';
import { toISODate } from '@/domain/time';
import { hasRole, requireSession } from '@/lib/auth';
import { badWeather, badWeatherDay, badWeatherList } from '@/lib/bad-weather';
import { fmtDate, fmtH, fmtMonth } from '@/lib/format';
import { seesPayItems } from '@/lib/pay-items';
import { nextMonth, prevMonth } from '@/lib/period';
import { listProjects } from '@/lib/repo';
import { WeatherDayForm } from './WeatherDayForm';

export const metadata: Metadata = { title: 'Schlechtwetter' };
export const dynamic = 'force-dynamic';

/** Hours lost to the weather: entered once for the crew, and the month as the BUAK wants it. */
export default async function BadWeatherPage({ searchParams }: { searchParams: { d?: string; m?: string } }) {
  const s = await requireSession('payroll');
  if (!badWeather(s.org)) redirect('/admin');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const asked = isoDate.safeParse(searchParams.d);
  const date = asked.success && asked.data <= today ? asked.data : today;
  const m = /^20\d{2}-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : date.slice(0, 7);
  const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5))];
  const enters = hasRole(s.user, 'manager');
  const people = enters ? await badWeatherDay(db, s, date) : [];
  const list = await badWeatherList(db, s, year, month);
  const projects = (await listProjects(db, s.org.id)).map(({ id, code, name }) => ({ id, code, name }));
  const href = ([y, mo]: [number, number]) => `/admin/schlechtwetter?m=${y}-${String(mo).padStart(2, '0')}`;
  return (
    <div>
      <PageHeader title="Schlechtwetter" subtitle="Stunden, die am Bau wegen des Wetters ausfallen: einmal für die Partie eintragen, fertig für Lohn und BUAK" />
      {enters &&
        (people.length ? (
          <ReadAfterTrial>
            <WeatherDayForm key={date} date={date} today={today} people={people} projects={projects} />
          </ReadAfterTrial>
        ) : (
          <EmptyState title="Noch niemand im Team" text="Sobald jemand im Team Arbeitszeit erfasst, kannst du hier ausgefallene Stunden eintragen." />
        ))}
      <Card
        className="mt-6"
        title={`Eingetragen im ${fmtMonth(year, month)}`}
        action={
          <div className="flex items-center gap-1">
            <Link className="btn-ghost btn-sm" href={href(prevMonth(year, month))} aria-label="Voriger Monat">
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <Link className="btn-ghost btn-sm" href={href(nextMonth(year, month))} aria-label="Nächster Monat">
              <ChevronRight className="w-5 h-5" />
            </Link>
          </div>
        }
      >
        {list.length ? (
          <>
            <ul className="divide-y divide-line text-sm" data-testid="weather-list">
              {list.map((p) => (
                <li key={p.id}>
                  <details className="group" open={p.days.some((d) => d.over)}>
                    <summary className="py-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 cursor-pointer">
                      <span className="font-medium inline-flex items-center gap-1">
                        <ChevronRight className="w-4 h-4 text-muted group-open:rotate-90" aria-hidden /> {p.name}
                      </span>
                      <span className="flex flex-wrap items-baseline gap-x-3">
                        {p.days.some((d) => d.over) && <Badge tone="amber">zu viel eingetragen</Badge>}
                        <span className="tabular-nums font-semibold">{fmtH(p.minutes)}</span>
                        {p.year > BAD_WEATHER_MINUTES ? <Badge tone="red">{fmtH(p.year - BAD_WEATHER_MINUTES)} über 320 h</Badge> : <span className="text-muted">noch {fmtH(BAD_WEATHER_MINUTES - p.year)} von 320 h</span>}
                      </span>
                    </summary>
                    <ul className="pb-3 pl-4 space-y-1">
                      {p.days.map((d) => (
                        <li key={d.id} className="flex flex-wrap items-center justify-between gap-x-3">
                          <span>
                            {fmtDate(d.date, { weekday: true })}: {fmtH(d.minutes)}, {[d.reason, d.project].filter(Boolean).join(', ')}
                            {d.over > 0 && <span className="block text-amber-800">Mit den gearbeiteten Stunden sind es {fmtH(d.over)} mehr, als der Tag hat. Bitte entfernen und neu eintragen.</span>}
                          </span>
                          {enters && <AbsenceRowActions id={d.id} requested={false} />}
                        </li>
                      ))}
                    </ul>
                  </details>
                </li>
              ))}
            </ul>
            {seesPayItems(s.user) && (
              <a className="btn-secondary btn-sm mt-3" href={`/api/export/bad-weather?m=${m}`}>
                <Download className="w-4 h-4" /> Liste für die BUAK (Excel)
              </a>
            )}
            <p className="text-xs text-muted mt-3">Die BUAK erstattet je Person höchstens 320 Stunden von 1. November bis 31. Oktober. Die Liste ersetzt den Antrag nicht, du überträgst sie ins e-BUAK-Portal.</p>
          </>
        ) : (
          <p className="text-sm text-muted">In diesem Monat ist nichts ausgefallen.</p>
        )}
      </Card>
    </div>
  );
}
