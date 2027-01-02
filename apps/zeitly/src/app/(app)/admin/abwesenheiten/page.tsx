import { Suspense } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { badWeather } from '@/lib/bad-weather';
import { requireSession } from '@/lib/auth';
import { visibleUsers } from '@/lib/repo';
import { DepartmentTabs } from '@/components/DepartmentTabs';
import { departmentsOf, listDepartments } from '@/lib/departments';
import { companyHolidays } from '@/lib/company-holiday';
import { absenceCalendar, type CalendarCell } from '@/lib/team-absences';
import { vacationYears } from '@/lib/vacation';
import { leftToManagers, toldByApp } from '@/lib/vacation-auto';
import { oldVacation, reminderPeople, reminderText, reminderTitle } from '@/lib/vacation-reminders';
import { de } from '@/i18n/core';
import { nextMonth, prevMonth } from '@/lib/period';
import { toISODate } from '@/domain/time';
import { ABSENCE_LABELS, fmtDate, fmtMonth, fmtNumber, fmtRange, WEEKDAYS_SHORT, partOfDay } from '@/lib/format';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { StandsIn } from '../StandsIn';
import { CompanyHoliday } from './CompanyHoliday';
import { ExtraHoursCard } from './ExtraHoursCard';
import { OldVacation } from './OldVacation';
import { EnterAbsence } from './EnterAbsence';

export const dynamic = 'force-dynamic';

/** A letter as well as a colour: the calendar has to work in print and for people who do not see the difference. */
const KINDS: Record<string, [string, string]> = {
  vacation: ['U', 'bg-emerald-200 text-emerald-900'],
  sick: ['K', 'bg-red-200 text-red-900'],
  time_comp: ['Z', 'bg-sky-200 text-sky-900'],
  special_leave: ['S', 'bg-violet-200 text-violet-900'],
  care_leave: ['P', 'bg-orange-200 text-orange-900'],
  training: ['F', 'bg-indigo-200 text-indigo-900'],
  unpaid: ['O', 'bg-gray-300 text-gray-900'],
  bad_weather: ['W', 'bg-cyan-200 text-cyan-900'],
  other: ['A', 'bg-stone-300 text-stone-900'],
};

function describe(name: string, c: CalendarCell): string | undefined {
  if (!c.absence) return undefined;
  return `${name}, ${fmtDate(c.date)}: ${ABSENCE_LABELS[c.absence.type]}${partOfDay({ half_day: c.absence.half, minutes: c.absence.minutes }, undefined, '½ Tag')}${c.absence.requested ? ', beantragt' : ''}`;
}

export default async function TeamAbsencesPage({ searchParams }: { searchParams: { m?: string; abt?: string } }) {
  const s = await requireSession('manager');
  if (s.user.role === 'payroll') redirect('/admin/export');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const m = /^20\d{2}-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5, 7))];
  const calendar = await absenceCalendar(db, s, year, month, searchParams.abt);
  const { departments, department } = departmentsOf(await listDepartments(db, s.org.id), calendar.everyone, searchParams.abt);
  const people = calendar.rows.map((r) => r.user).filter((u) => u.active);
  const holidays = await companyHolidays(db, s);
  // everybody, also people without time recording and of other departments
  const team = await visibleUsers(db, s.user);
  const thisYear = Number(today.slice(0, 4));
  const accountYear = year === thisYear + 1 ? year : thisYear;
  // the calendar leaves out people without time recording, who have vacation all the same
  const toRemind = await reminderPeople(db, s, department);
  const accounts = await vacationYears(db, s.org, accountYear === thisYear ? [...new Map([...people, ...toRemind].map((u) => [u.id, u])).values()] : people, accountYear, today);
  const old = await oldVacation(db, s, toRemind, accountYear === thisYear ? accounts : undefined);
  const href = ([y, mo]: [number, number], abt = department) => `/admin/abwesenheiten?m=${y}-${String(mo).padStart(2, '0')}${abt ? `&abt=${abt}` : ''}`;
  const used = [...new Set(calendar.absences.map((a) => a.type))];
  const nameOf = new Map(calendar.rows.map((r) => [r.user.id, r.user.name]));

  return (
    <div>
      <PageHeader
        title="Abwesenheiten"
        subtitle="Wer ist wann weg, und wie viel Urlaub ist offen"
        action={
          <div className="flex items-center gap-1">
            <Link className="btn-ghost btn-sm" href={href(prevMonth(year, month))} aria-label="Voriger Monat">
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <span className="font-semibold min-w-[8rem] text-center">{fmtMonth(year, month)}</span>
            <Link className="btn-ghost btn-sm" href={href(nextMonth(year, month))} aria-label="Nächster Monat">
              <ChevronRight className="w-5 h-5" />
            </Link>
          </div>
        }
      />
      <StandsIn s={s} />
      <EnterAbsence today={today} people={team.filter((u) => u.role !== 'payroll' && u.id !== s.user.id).map((u) => ({ id: u.id, name: u.name }))} />
      {badWeather(s.org) && (
        <p className="text-sm mb-4">
          <Link className="text-brand font-medium hover:underline" href={`/admin/schlechtwetter?m=${m}`}>Schlechtwetter eintragen und ansehen</Link>
        </p>
      )}
      <DepartmentTabs className="mb-3" departments={departments} current={department} href={(id) => href([year, month], id)} />
      <Card className="mb-4">
        {calendar.rows.length === 0 ? (
          <EmptyState title="Niemand im Team" text="Ordne Mitarbeiter:innen in den Stammdaten einer Führungskraft zu." />
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto" tabIndex={0} role="region" aria-label={`Kalender ${fmtMonth(year, month)}`}>
              <table className="border-separate border-spacing-0 text-xs w-full" data-testid="absence-calendar">
                <thead>
                  <tr>
                    <th scope="col" className="sticky left-0 bg-card text-left font-medium text-muted pr-2 z-10">
                      Person
                    </th>
                    {calendar.days.map((d) => (
                      <th key={d.date} scope="col" title={d.holiday} className={clsx('font-normal text-center px-0 min-w-[1.35rem]', d.date === today ? 'text-brand font-bold' : d.holiday || d.weekday > 5 ? 'text-muted/70' : 'text-muted')}>
                        <span className="block text-[10px]">{WEEKDAYS_SHORT[d.weekday - 1]}</span>
                        {Number(d.date.slice(8))}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {calendar.rows.map(({ user, cells }) => (
                    <tr key={user.id}>
                      <th scope="row" className="sticky left-0 bg-card text-left font-medium pr-2 py-0.5 max-w-[10rem] truncate z-10">
                        <Link className="hover:underline" href={`/admin/mitarbeiter/${user.id}?m=${m}&tab=urlaub`}>
                          {user.name}
                        </Link>
                      </th>
                      {cells.map((c) => (
                        <td key={c.date} className={clsx('border-t border-line p-px h-7', c.free && 'bg-black/5')}>
                          {c.absence && (
                            <span title={describe(user.name, c)} aria-label={describe(user.name, c)} role="img" className={clsx('flex items-center justify-center h-6 rounded-sm font-semibold', c.absence.requested ? 'border border-dashed border-gray-500 text-ink' : KINDS[c.absence.type][1], c.free && 'opacity-40')}>
                              {KINDS[c.absence.type][0]}
                              {c.absence.half && '½'}
                            </span>
                          )}
                        </td>
                      ))}
                    </tr>
                  ))}
                  <tr>
                    <th scope="row" className="sticky left-0 bg-card text-left font-normal text-muted pr-2 z-10">
                      Weg
                    </th>
                    {calendar.days.map((d) => (
                      <td key={d.date} className={clsx('border-t border-line text-center tabular-nums', d.away > 1 ? 'font-semibold' : 'text-muted')}>
                        {d.away || ''}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
            <ul className="md:hidden divide-y divide-line text-sm" data-testid="absence-list">
              {calendar.absences.map((a) => (
                <li key={a.id} className="py-2 flex items-center justify-between gap-3">
                  <div>
                    <div className="font-medium">{nameOf.get(a.user_id)}</div>
                    <div className="text-muted">
                      {ABSENCE_LABELS[a.type]}
                      {partOfDay(a, undefined, '½ Tag')} · {fmtRange(a.date_from, a.date_to)}
                    </div>
                  </div>
                  <Badge tone={a.status === 'approved' ? 'green' : 'amber'}>{a.status === 'approved' ? 'Genehmigt' : 'Beantragt'}</Badge>
                </li>
              ))}
              {calendar.absences.length === 0 && <li className="py-2 text-muted">In diesem Monat ist niemand weg.</li>}
            </ul>
            <p className="hidden md:flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted mt-3">
              {used.map((t) => (
                <span key={t} className="inline-flex items-center gap-1">
                  <span className={clsx('inline-flex items-center justify-center w-5 h-5 rounded-sm font-semibold', KINDS[t][1])}>{KINDS[t][0]}</span> {ABSENCE_LABELS[t]}
                </span>
              ))}
              {calendar.absences.some((a) => a.status === 'requested') && (
                <span className="inline-flex items-center gap-1">
                  <span className="inline-block w-5 h-5 rounded-sm border border-dashed border-gray-500" /> beantragt
                </span>
              )}
              <span className="inline-flex items-center gap-1">
                <span className="inline-block w-5 h-5 rounded-sm bg-black/5" /> arbeitsfrei
              </span>
            </p>
          </>
        )}
      </Card>

      <CompanyHoliday department={department ?? undefined} entered={holidays} departments={departments.map((d) => ({ id: d.id, name: d.name }))} />

      <Suspense key={`${m} ${department}`}>
        <ExtraHoursCard s={s} year={year} month={month} department={department} today={today} />
      </Suspense>

      {old.length > 0 && <OldVacation key={department ?? ''} people={old} year={thisYear} byApp={[...toldByApp(s.org, toRemind, old)]} left={[...leftToManagers(s.org, toRemind, old)]} sample={{ title: reminderTitle(de), text: reminderText(de, thisYear, old[0].old) }} timeZone={s.org.time_zone} />}

      {people.length > 0 && (
        <Card title={`Urlaubskonten ${accountYear}`}>
          <ul className="divide-y divide-line text-sm" data-testid="vacation-accounts">
            {people.map((u) => {
              const v = accounts.get(u.id)!;
              return (
                <li key={u.id}>
                  <Link href={`/admin/mitarbeiter/${u.id}?tab=urlaub`} className="py-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 hover:bg-black/5">
                    <span>
                      <span className="font-medium">{u.name}</span>
                      <span className="block text-muted">
                        {[!v.unknown && `${fmtNumber(v.available - v.after)} verfügbar${v.after ? ' bis zum Austritt' : ''}`, v.taken && `${fmtNumber(v.taken)} genommen`, v.ahead && `${fmtNumber(v.ahead)} genehmigt`, v.requested && `${fmtNumber(v.requested)} beantragt`].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="flex items-center gap-2">
                      {v.old > 0 && <Badge tone="amber">{fmtNumber(v.old)} alt</Badge>}
                      {!v.start && v.carryOver === null && <Badge>{v.unknown ? 'Stand fehlt' : 'Übertrag fehlt'}</Badge>}
                      {!v.unknown && <span className={clsx('tabular-nums font-semibold', v.left < 0 && 'text-amber-800')}>{v.left < 0 ? `${fmtNumber(-v.left)} zu viel` : `${fmtNumber(v.left)} offen`}</span>}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted mt-2">„Offen“ rechnet beantragte Tage schon weg.{people.some((u) => accounts.get(u.id)!.old > 0) && ` „Alt“ sind Tage aus ${accountYear - 2} oder früher, die mit Jahresende verjähren können.`}</p>
        </Card>
      )}
    </div>
  );
}
