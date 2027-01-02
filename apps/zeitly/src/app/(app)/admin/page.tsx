import { NewNotices } from '@/components/Notices';
import { badWeather } from '@/lib/bad-weather';
import { projectProgress, projectsFor, tightBudgets } from '@/lib/project-report';
import { TightBudgets } from './projekte/TightBudgets';
import { noticesFor } from '@/lib/notices';
import { Suspense } from 'react';
import Link from 'next/link';
import { getDb } from '@/db/client';
import { hasRole, requireSession } from '@/lib/auth';
import { evaluateOrgMonth } from '@/lib/export/common';
import { isLockedStatus, listEntriesOf, listOrgAbsences, recordsTime, visibleUsers } from '@/lib/repo';
import { addDays, toISODate, weekStart } from '@/domain/time';
import { openCasual } from '@/lib/casual';
import { uncoveredDuties } from '@/lib/oncall';
import { waitingQuestions } from '@/lib/payroll-questions';
import { unfilledShifts } from '@/lib/replacement';
import { staffingAhead } from '@/lib/staffing';
import { handoverWishes } from '@/lib/handover';
import { whereOf } from '@/domain/places';
import { fmtDate, fmtDateTime, fmtH, fmtMonth, fmtTime, PERIOD_LABELS } from '@/lib/format';
import { EnterLink } from '@/components/after-trial';
import { Badge, Card, EmptyState, PageHeader, Stat } from '@/components/ui';
import { departmentsOf, listDepartments } from '@/lib/departments';
import { guestsOf } from '@/lib/guests';
import { DepartmentTabs } from '@/components/DepartmentTabs';
import { trialOf } from '@/lib/trial';
import { asksChristmas } from '@/domain/holidays';
import { orgRules, userEmployment } from '@/lib/org';
import { accountFrom, monthDue, prevMonth } from '@/lib/period';
import { balanceToDate } from '@/domain/workday';
import { onlyHours } from '@/domain/rules';
import { limitText, monthLoads, overLimit } from '@/lib/month-limit';
import { isForgotten, missingOf, openRequests, unplannedText, workedUnplanned } from '@/lib/open-points';
import { plannedStop } from '@/lib/clock';
import { listPublishedShifts } from '@/lib/repo-v2';
import { openAccess } from '@/lib/access';
import { teleworkWithoutAgreement } from '@/lib/telework';
import { upcoming, type Upcoming } from '@/lib/upcoming';
import { retentionDue } from '@/lib/maintenance';
import { expiringSoon } from '@/lib/qualifications';
import { todayBoard, type ClockNow } from '@/lib/today';
import { StartSteps } from './StartSteps';
import { EndAccess, EndClock, RemindAll, RemindButton } from './OpenPoints';
import { PersonLink, Today } from './Today';
import { CasualDays } from './CasualDays';
import { Handovers } from './Handovers';
import { SwapCard } from './SwapCard';
import { ChristmasDays } from './ChristmasDays';
import { MonthEnd } from './MonthEnd';
import { OldVacationHint } from './OldVacationHint';
import { DateDone } from './DateDone';
import { TermsEnd } from './TermsEnd';
import { dateHints, dateText } from '@/domain/contract-dates';
import { datesAhead, termsByDay } from '@/lib/contract-dates';

export const dynamic = 'force-dynamic';

/** What a date that comes up means for whoever has to act on it. */
function comingText(x: Upcoming, today: string): string {
  const day = fmtDate(x.date);
  switch (x.kind) {
    case 'permit':
      return `Aufenthaltstitel oder Bewilligung ${x.date < today ? 'abgelaufen am' : 'gültig bis'} ${day}`;
    case 'last_day':
      return `letzter Arbeitstag am ${day}`;
    case 'service':
      return x.date <= today ? `seit ${day} 25 Dienstjahre: Im Vertrag fehlt die sechste Urlaubswoche` : `25 Dienstjahre am ${day}, ab dann sechs Wochen Urlaub`;
    case 'subsidy':
      return `Krankenstand: Zuschuss der AUVA nur noch bis ${day} beantragen`;
    case 'half_pay':
      return x.date <= today ? `Krankenstand: seit ${day} nur noch halbes Entgelt vom Betrieb` : `dauert der Krankenstand an, ab ${day} nur noch halbes Entgelt vom Betrieb`;
    case 'no_pay':
      return x.date <= today ? `Krankenstand: seit ${day} kein Entgelt vom Betrieb mehr` : `dauert der Krankenstand an, ab ${day} kein Entgelt vom Betrieb mehr`;
    case 'workdays':
      return `seit ${day} andere Zahl an Arbeitstagen pro Woche: offenen Urlaub umrechnen`;
  }
}
const COMING_TAB = { permit: 'onboarding', last_day: 'urlaub', half_pay: 'urlaub', no_pay: 'urlaub', workdays: 'urlaub', service: 'stammdaten' };

export default async function AdminHome({ searchParams }: { searchParams: { m?: string; abt?: string } }) {
  const s = await requireSession();
  const db = await getDb();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const m = /^\d{4}-\d{2}$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const year = Number(m.slice(0, 4));
  const month = Number(m.slice(5, 7));
  const isCurrent = m === today.slice(0, 7);
  const all = await evaluateOrgMonth(db, s, year, month);
  const { departments, department } = departmentsOf(await listDepartments(db, s.org.id), all.employees.map((e) => e.user), searchParams.abt);
  const data = { ...all, employees: all.employees.filter((e) => !department || e.user.department_id === department) };
  const href = (month: string, abt = department) => `/admin?m=${month}${abt ? `&abt=${abt}` : ''}`;
  const visible = (await visibleUsers(db, s.user, { includeInactive: true })).filter((u) => !department || u.department_id === department);
  const { rows: timers } = await db.query<ClockNow & { break_minutes: number }>(`select t.user_id, u.name, t.started_at, t.location, t.type, t.break_started_at, t.break_minutes from zt_timers t join zt_users u on u.id = t.user_id where t.org_id = $1 and t.user_id = any($2::uuid[]) order by t.started_at`, [s.org.id, visible.map((u) => u.id)]);
  const { rows: todayDone } = await db.query<{ user_id: string; minutes: number }>(
    `select user_id, sum(coalesce(duration_minutes, extract(epoch from (end_at - start_at))/60 - break_minutes))::int as minutes from zt_time_entries where org_id = $1 and date = $2 and deleted_at is null and end_at is not null and type <> 'oncall' group by user_id`,
    [s.org.id, today],
  );
  const closed = !!trialOf(s.org)?.over;
  const manager = hasRole(s.user, 'manager'); // payroll only reads
  const canAct = manager && !closed; // and after the trial everybody does
  const forgotten = timers.filter(isForgotten);
  const startDays = forgotten.map((t) => toISODate(t.started_at, tz)).sort();
  const span = startDays.length ? ([addDays(startDays[0], -1), startDays.at(-1)!] as const) : null;
  const theirShifts = span ? await listPublishedShifts(db, s.org.id, ...span, forgotten.map((t) => t.user_id)) : [];
  const theirEntries = span ? await listEntriesOf(db, s.org.id, forgotten.map((t) => t.user_id), ...span) : [];
  const plannedEnd = (t: ClockNow) => plannedStop(theirShifts.filter((x) => x.user_id === t.user_id).map((x) => ({ date: x.date, start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes })), t.started_at, tz, theirEntries.filter((e) => e.user_id === t.user_id).map((e) => ({ startAt: e.start_at, endAt: e.end_at, breakMinutes: e.break_minutes })));
  const requests = await openRequests(db, s.org.id, year, month);
  const board = isCurrent ? await todayBoard(db, s.org, data.employees, timers, await listOrgAbsences(db, s.org.id, today, today, 'requested')) : [];
  const guests = isCurrent ? (await guestsOf(db, s, today, today)).filter((g) => !department || g.departmentId === department) : [];
  // a submitted month is the manager's turn, on the page "Freigaben"
  const gaps = data.employees.filter((e) => !isLockedStatus(e.period?.status)).map((e) => ({ user: e.user, days: missingOf(e, requests, timers.find((t) => t.user_id === e.user.id)) })).filter((g) => g.days.length);
  const unplanned = data.employees.filter((e) => !isLockedStatus(e.period?.status)).map((e) => ({ user: e.user, days: workedUnplanned(e) })).filter((x) => x.days.length);
  const toRemind = gaps.map((g) => g.user).filter((u) => u.active && u.email && u.id !== s.user.id).map((u) => ({ id: u.id, name: u.name }));
  const casual = isCurrent && !closed ? (await openCasual(db, s)).filter((d) => visible.some((u) => u.id === d.userId)) : [];
  const uncovered = isCurrent ? await uncoveredDuties(db, s) : [];
  const asked = isCurrent && hasRole(s.user, 'admin') ? await waitingQuestions(db, s.org.id) : null;
  const unfilled = isCurrent && canAct ? await unfilledShifts(db, s) : [];
  const understaffed = isCurrent && canAct ? await staffingAhead(db, s) : [];
  const wishes = isCurrent && canAct ? await handoverWishes(db, s) : [];
  const stillIn = isCurrent && hasRole(s.user, 'admin') ? (await openAccess(db, s.org, today)).filter((u) => u.id !== s.user.id && (u.role !== 'owner' || s.user.role === 'owner')) : [];
  const coming = isCurrent && hasRole(s.user, 'admin') ? (await upcoming(db, s.org, today)).filter((x) => visible.some((u) => u.id === x.id)) : [];
  const ahead = isCurrent && manager ? (await datesAhead(db, s, today)).filter((x) => visible.some((u) => u.id === x.userId)) : [];
  const projects = isCurrent ? (await projectsFor(db, s)).projects.filter((p) => p.active) : [];
  const tight = tightBudgets(projects, await projectProgress(db, s.org, projects));
  const unagreed = isCurrent && hasRole(s.user, 'admin') ? await teleworkWithoutAgreement(db, s.org.id, today) : [];
  const expired = isCurrent && hasRole(s.user, 'owner') ? await retentionDue(db, s.org.id) : null;
  const expiring = isCurrent && manager ? (await expiringSoon(db, s, today)).filter((x) => visible.some((u) => u.id === x.userId)) : [];
  const loads = isCurrent && manager ? await monthLoads(db, s.org, visible.filter((u) => u.active), m) : null;
  const over = visible.flatMap((u) => ((x) => (x && overLimit(x) ? [{ user: u, load: x }] : []))(loads?.get(u.id)));
  const askChristmas = isCurrent && hasRole(s.user, 'admin') && !closed && asksChristmas(today, s.org.settings.extraHolidays);
  const [py, pm] = prevMonth(year, month);
  const hadMonth = visible.some((u) => u.role !== 'payroll' && recordsTime(u) && accountFrom(userEmployment(u), u.created_at) < `${m}-01`); // nothing to export in the first month
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const totals = data.employees.reduce((a, e) => ({ worked: a.worked + e.summary.workedMinutes, target: a.target + (onlyHours(e.employment, e.summary) ? 0 : e.summary.targetMinutes), ot: a.ot + e.summary.overtimeMinutes, errors: a.errors + e.summary.errorCount }), { worked: 0, target: 0, ot: 0, errors: 0 });
  const openPeriods = data.employees.filter((e) => !isLockedStatus(e.period?.status) && monthDue(e)).length;
  const submitted = data.employees.filter((e) => e.period?.status === 'submitted').length;
  // nobody has ever been there whose times could be shown
  const empty = isCurrent && !department && !visible.some((u) => u.role !== 'payroll' && recordsTime(u));
  const others = visible.some((u) => u.role !== 'payroll' && u.id !== s.user.id);

  return (
    <div>
      <PageHeader title="Team" subtitle={s.org.name} action={
        <>
          {others && s.user.role !== 'payroll' && <EnterLink href="/admin/tag" className="btn-secondary btn-sm">Tag für mehrere eintragen</EnterLink>}
          {others && s.user.role !== 'payroll' && badWeather(s.org) && <EnterLink href="/admin/schlechtwetter" className="btn-secondary btn-sm">Schlechtwetter</EnterLink>}
          {hadMonth && <Link href="/admin/export" className="btn-secondary btn-sm">Export {fmtMonth(py, pm)}</Link>}
        </>
      } />

      <NewNotices notices={await noticesFor(db, s.org, s.user.id, { unread: true })} timeZone={tz} className="mb-4" />
      {isCurrent && hasRole(s.user, 'admin') && <StartSteps db={db} org={s.org} />}

      {uncovered.length > 0 && (
        <p className="text-sm bg-amber-50 text-amber-900 rounded-lg p-3 mb-4" data-testid="oncall-missing">
          In Rufbereitschaft eingeteilt, aber nicht da: {uncovered.map((b) => `${b.name} (${b.text})`).join(', ')}.{' '}
          {canAct && (
            <Link className="underline" href="/admin/rufbereitschaft">
              Jemand anderen einteilen
            </Link>
          )}
        </p>
      )}
      {asked && (
        <p className="text-sm bg-amber-50 text-amber-900 rounded-lg p-3 mb-4" data-testid="payroll-asks">
          Die Lohnverrechnung hat {asked.count === 1 ? 'eine Rückfrage' : `${asked.count} Rückfragen`}.{' '}
          <Link className="underline" href={`/admin/export?m=${asked.month}#rueckfragen`}>
            {closed ? 'Lesen' : 'Lesen und antworten'}
          </Link>
        </p>
      )}
      <DepartmentTabs className="mb-3" departments={departments} current={department} href={(id) => href(m, id)} />
      {isCurrent && board.length + guests.length > 0 && <Today rows={board} guests={guests} timeZone={tz} canCall={hasRole(s.user, 'manager')} />}
      {forgotten.length + gaps.length + unplanned.length > 0 && (
        <Card title={isCurrent ? 'Zu klären' : `Zu klären im ${fmtMonth(year, month)}`} id="klaeren" className="mb-4">
          {canAct && toRemind.length > 1 && <RemindAll key={`${m} ${department}`} people={toRemind} year={year} month={month} />}
          <ul className="divide-y divide-line text-sm" data-testid="to-clear">
            {forgotten.map((t) => (
              <li key={`clock-${t.user_id}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <span className="font-medium">{t.name}</span> <span className="text-muted">· Uhr läuft seit {fmtDateTime(t.started_at, tz)}</span>
                </span>
                {manager && <EndClock userId={t.user_id} startedAt={t.started_at} timeZone={tz} clocked={t.break_minutes > 0 || !!t.break_started_at} planned={plannedEnd(t)} />}
              </li>
            ))}
            {gaps.map(({ user, days }) => (
              <li key={user.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <PersonLink id={manager && user.id} query={`?m=${m}#${days[0]}`} className="font-medium underline">
                    {user.name}
                  </PersonLink>{' '}
                  <span className="text-muted">
                    · {days.length} {days.length === 1 ? 'Tag' : 'Tage'} ohne Zeiten: {days.slice(0, 5).map((d) => fmtDate(d, { weekday: true, year: false })).join(' · ')}
                    {days.length > 5 && ` und ${days.length - 5} weitere`}
                  </span>
                </span>
                {canAct && user.active && user.id !== s.user.id && user.email && <RemindButton userId={user.id} year={year} month={month} />}
                {canAct && user.active && !user.email && (
                  <Link href={`/admin/mitarbeiter/${user.id}?m=${m}&eintragen=1#${days[0]}`} className="btn-ghost btn-sm" aria-label={`Zeiten von ${user.name} eintragen`}>
                    Eintragen
                  </Link>
                )}
              </li>
            ))}
            {unplanned.map(({ user, days }) => (
              <li key={`free-${user.id}`} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <PersonLink id={manager && user.id} query={`?m=${m}#${days[0]}`} className="font-medium underline">
                    {user.name}
                  </PersonLink>{' '}
                  <span className="text-muted">· {unplannedText(days)}, jede Stunde zählt als Plus</span>
                </span>
                {canAct && (
                  <Link href={`/admin/dienstplan?w=${weekStart(days[0])}`} className="btn-ghost btn-sm" aria-label={`Dienstplan für ${user.name} nachtragen`}>
                    Dienstplan
                  </Link>
                )}
              </li>
            ))}
          </ul>
        </Card>
      )}

      {understaffed.length > 0 && (
        <Card title="Zu wenige Leute eingeteilt" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="understaffed">
            {understaffed.map((x) => (
              <li key={x.place} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{x.place}</span> <span className="text-muted">· {x.dates.slice(0, 4).map((d) => fmtDate(d, { weekday: true, year: false }).replace(', ', ' ')).join(', ')}{x.dates.length > 4 && ` und ${x.dates.length - 4 === 1 ? 'ein weiterer Tag' : `${x.dates.length - 4} weitere Tage`}`}</span>
                </span>
                <Link href={`/admin/dienstplan?w=${weekStart(x.dates[0])}`} className="btn-secondary btn-sm" aria-label={`Dienstplan für ${x.place}`}>
                  Dienstplan
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {unfilled.length > 0 && (
        <Card title="Schichten ohne Besetzung" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="unfilled">
            {unfilled.map((x) => (
              <li key={x.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <span className="font-medium">
                    {fmtDate(x.date, { weekday: true, year: false })} {x.start}–{x.end}
                  </span>{' '}
                  <span className="text-muted">
                    · {whereOf(x.location, x.project)} · {x.person ? `${x.person} (${x.away})` : 'noch niemand eingeteilt'}{x.asked > 0 && ` · ${x.asked} gefragt${x.declined ? `, ${x.declined} abgesagt` : ''}`}
                  </span>
                </span>
                <Link href={`/admin/dienstplan?w=${weekStart(x.date)}&ersatz=${x.id}`} className="btn-secondary btn-sm">
                  {x.person ? 'Ersatz finden' : 'Jemanden finden'}
                </Link>
              </li>
            ))}
          </ul>
        </Card>
      )}

      {empty && (
        <Card>
          <EmptyState title={others ? 'Im Team erfasst niemand Arbeitszeit' : 'Noch niemand im Team'} text={`Hier siehst du, wer gerade arbeitet, welche Tage fehlen und wie die Zeitkonten stehen, sobald ${others ? 'das jemand tut' : 'jemand angelegt ist'}.`} action={!closed && hasRole(s.user, 'admin') && <Link href="/admin/mitarbeiter/neu" className="btn-secondary btn-sm">Eine Person anlegen</Link>} />
        </Card>
      )}
      {!empty && (
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
          <Stat label="Jetzt eingestempelt" value={timers.length} hint={`von ${data.employees.length} Mitarbeiter:innen`} />
          <Stat label={`Ist ${isCurrent ? 'bisher' : ''}`} value={fmtH(totals.worked)} hint={`Soll ${fmtH(totals.target)}`} />
          <Stat label="Überstunden" value={fmtH(totals.ot)} hint={fmtMonth(year, month)} />
          <Stat label="Auffälligkeiten" value={totals.errors} tone={totals.errors ? 'warn' : 'good'} hint="Verstöße gegen Arbeitszeitgrenzen" />
        </div>
      )}

      {isCurrent && canAct && (
        <Suspense key={`end-${department ?? ''}`}>
          <MonthEnd db={db} s={s} department={department} />
        </Suspense>
      )}

      <CasualDays days={casual} />
      <Handovers wishes={wishes} />
      {isCurrent && canAct && (
        <Suspense>
          <SwapCard db={db} s={s} />
        </Suspense>
      )}

      {isCurrent && canAct && (
        <Suspense key={department ?? ''}>
          <OldVacationHint db={db} s={s} department={department} />
        </Suspense>
      )}

      {stillIn.length > 0 && (
        <Card title="Ausgetreten, Zugang noch offen" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="open-access">
            {stillIn.map((u) => (
              <li key={u.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0">
                  <Link href={`/admin/mitarbeiter/${u.id}?tab=urlaub`} className="font-medium hover:underline">
                    {u.name}
                  </Link>{' '}
                  <span className="text-muted">
                    · letzter Arbeitstag {fmtDate(u.endDate)}
                    {u.until && `, Zugang endet am ${fmtDate(u.until)} von selbst`}
                  </span>
                </span>
                <EndAccess id={u.id} name={u.name} />
              </li>
            ))}
          </ul>
          {stillIn.some((u) => !u.until) && (
            <p className="text-xs text-muted mt-2">
              Fairhours kann das von selbst erledigen: <Link href="/admin/einstellungen#zugang" className="underline">Einstellungen</Link>.
            </p>
          )}
        </Card>
      )}

      {over.length > 0 && (
        <Card title="Mehr Stunden als vereinbart" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="over-limit">
            {over.map(({ user, load }) => (
              <li key={user.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">
                  <PersonLink id={user.id} query={`?m=${m}`} className="font-medium underline">
                    {user.name}
                  </PersonLink>{' '}
                  <span className="text-muted">
                    · {limitText(load, m)}
                    {load.ahead > 0 && `, davon ${fmtH(load.ahead)} noch geplant`}
                  </span>
                </span>
                {canAct && load.ahead > 0 && (
                  <Link href="/admin/dienstplan" className="btn-ghost btn-sm" aria-label={`Dienstplan von ${user.name} ändern`}>
                    Dienstplan
                  </Link>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted mt-2">Über der Geringfügigkeitsgrenze ist die Person voll versichert, mit Beiträgen für beide Seiten. Bitte mit der Lohnverrechnung klären.</p>
        </Card>
      )}

      {ahead.length > 0 && (
        <Card title="Termine im Vertrag" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="contract-dates">
            {ahead.map((x) => (
              <li key={x.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                <span className="min-w-0 break-words">
                  <Link href={`/admin/mitarbeiter/${x.userId}${hasRole(s.user, 'admin') ? '?tab=stammdaten' : ''}`} className="font-medium hover:underline">
                    {x.name}
                  </Link>{' '}
                  <span className={x.due < today ? 'text-red-700' : 'text-muted'}>· {dateText(x, today, fmtDate(x.due))}</span>
                </span>
                {hasRole(s.user, 'admin') && <DateDone id={x.id} label={`${x.name}, ${dateText(x, today, fmtDate(x.due))}`} />}
              </li>
            ))}
          </ul>
          {hasRole(s.user, 'admin') && termsByDay(ahead).map(([due, people]) => <TermsEnd key={due} due={due} ids={people.map((x) => x.id)} names={people.map((x) => x.name)} />)}
          {ahead.some((x) => x.kind !== 'other') && (
            <p className="text-xs text-muted mt-2">{[...dateHints(ahead, today), ...(hasRole(s.user, 'admin') ? ['Geht die Person, trag bei ihr den Austritt ein. Bleibt sie, tippe auf „Erledigt“.'] : [])].join(' ')}</p>
          )}
        </Card>
      )}

      {coming.length > 0 && (
        <Card title="Demnächst" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="coming">
            {coming.map((x) => (
              <li key={`${x.id}-${x.kind}-${x.date}`} className="py-2">
                <Link href={x.kind === 'subsidy' ? '/admin/auva-zuschuss' : `/admin/mitarbeiter/${x.id}?tab=${COMING_TAB[x.kind]}`} className="font-medium hover:underline">
                  {x.name}
                </Link>{' '}
                <span className={x.kind === 'permit' && x.date < today ? 'text-red-700' : 'text-muted'}>· {comingText(x, today)}</span>
              </li>
            ))}
          </ul>
          {coming.some((x) => x.kind !== 'last_day' && x.kind !== 'subsidy') && <p className="text-xs text-muted mt-2">{[coming.some((x) => x.kind === 'permit') && 'Ohne gültige Bewilligung darf niemand beschäftigt werden (AuslBG). Eine Verlängerung im Personalfragebogen eintragen.', coming.some((x) => x.kind === 'service') && 'Vordienstzeiten können den höheren Urlaub schon früher auslösen (§§ 2, 3 UrlG).', coming.some((x) => x.kind === 'half_pay' || x.kind === 'no_pay') && 'Danach zahlt meist die Krankenkasse Krankengeld, dafür braucht sie eine Arbeits- und Entgeltbestätigung. Nach einem Arbeitsunfall und für Lehrlinge gelten andere Fristen.'].filter(Boolean).join(' ')}</p>}
        </Card>
      )}

      {expiring.length > 0 && (
        <Card title="Qualifikationen laufen ab" action={<Link href="/admin/qualifikationen" className="btn-secondary btn-sm">Ansehen</Link>} className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="expiring">
            {expiring.map((x) => (
              <li key={`${x.userId}-${x.name}`} className="py-2">
                <span className="font-medium">{x.person}</span>{' '}
                <span className={x.until < today ? 'text-red-700' : 'text-muted'}>
                  · {x.name} {x.until < today ? 'abgelaufen am' : 'gültig bis'} {fmtDate(x.until)}
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <TightBudgets projects={tight} />
      {unagreed.length > 0 && (
        <Card title="Telearbeit ohne Vereinbarung" className="mb-4">
          <ul className="divide-y divide-line text-sm" data-testid="telework">
            {unagreed.map((u) => (
              <li key={u.id} className="py-2">
                <Link href={`/admin/mitarbeiter/${u.id}?tab=stammdaten`} className="font-medium hover:underline">
                  {u.name}
                </Link>{' '}
                <span className="text-muted">· {u.days} Tage in den letzten 90 Tagen</span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted mt-2">Regelmäßige Telearbeit braucht eine schriftliche Vereinbarung (§ 2h AVRAG). Liegt sie vor, in den Stammdaten der Person ankreuzen.</p>
        </Card>
      )}

      {expired && (
        <p className="card p-4 mb-4 text-sm" data-testid="retention-due">
          <span className="font-medium">Löschlauf fällig:</span> Für Aufzeichnungen bis {fmtDate(expired)} ist die Aufbewahrungsfrist abgelaufen.{' '}
          <Link href="/admin/einstellungen#loeschlauf" className="underline">
            Ansehen und löschen
          </Link>
        </p>
      )}

      {askChristmas && <ChristmasDays initial={orgRules(s.org).extraHolidays} />}

      {!empty && (
        <Card
          title={`Monatsübersicht ${fmtMonth(year, month)}`}
          action={
            <div className="flex items-center gap-1 text-sm">
              <Link className="btn-ghost btn-sm" aria-label={fmtMonth(py, pm)} href={href(`${py}-${String(pm).padStart(2, '0')}`)}>
                ‹
              </Link>
              <Link className="btn-ghost btn-sm" aria-label={fmtMonth(ny, nm)} href={href(`${ny}-${String(nm).padStart(2, '0')}`)}>
                ›
              </Link>
            </div>
          }
          padded={false}
        >
          <div className="overflow-x-auto p-2">
            <table className="table table-stack sm:min-w-[720px]">
              <thead>
                <tr>
                  <th scope="col">Mitarbeiter:in</th>
                  <th scope="col" className="text-right">Heute</th>
                  <th scope="col" className="text-right">Ist</th>
                  <th scope="col" className="text-right">Soll</th>
                  <th scope="col" className="text-right">Saldo</th>
                  <th scope="col" className="text-right">ÜSt</th>
                  <th scope="col" className="text-right">Urlaub/KS</th>
                  <th scope="col" className="text-center">Prüfung</th>
                  <th scope="col">Status</th>
                </tr>
              </thead>
              <tbody>
                {data.employees.map((e) => {
                  const sum = e.summary;
                  const t = todayDone.find((x) => x.user_id === e.user.id)?.minutes ?? 0;
                  const bal = isCurrent ? balanceToDate(sum, today) : sum.balanceEndMinutes;
                  const plain = onlyHours(e.employment, sum);
                  const st = e.period?.status ?? 'open';
                  return (
                    <tr key={e.user.id} className="hover:bg-black/[0.02]">
                      <td>
                        <PersonLink id={manager && e.user.id} query={`?m=${m}`} className="font-medium hover:underline">
                          {e.user.name}
                        </PersonLink>
                        <div className="text-xs text-muted">{e.user.personnel_no || e.user.email}</div>
                      </td>
                      <td data-label="Heute" className="text-right tabular-nums">{isCurrent ? fmtH(t) : '–'}</td>
                      <td data-label="Ist" className="text-right tabular-nums">{fmtH(sum.workedMinutes)}</td>
                      <td data-label="Soll" className="text-right tabular-nums">{plain ? '–' : fmtH(sum.targetMinutes)}</td>
                      <td data-label="Saldo" className={`text-right tabular-nums font-medium ${plain ? '' : bal < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{plain ? '–' : fmtH(bal, true)}</td>
                      <td data-label="ÜSt" className="text-right tabular-nums">{fmtH(sum.overtimeMinutes)}</td>
                      <td data-label="Urlaub/KS" className="text-right tabular-nums">
                        {sum.absenceDays.vacation} / {sum.absenceDays.sick}
                      </td>
                      <td data-label="Prüfung" className="text-center">{sum.errorCount ? <Badge tone="red">{sum.errorCount}</Badge> : sum.warnCount ? <Badge tone="amber">{sum.warnCount}</Badge> : <Badge tone="green">ok</Badge>}</td>
                      <td className="stack-top">
                        <Badge tone={st === 'approved' || st === 'exported' ? 'green' : st === 'submitted' ? 'blue' : 'gray'}>{PERIOD_LABELS[st]}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {!isCurrent && (openPeriods > 0 || submitted > 0) && (
            <div className="px-4 pb-4 text-sm text-muted">
              {submitted > 0 && (
                <span>
                  {submitted} eingereicht
                  {manager && (
                    <>
                      {' '}–{' '}
                      <Link href="/admin/freigaben" className="underline">
                        jetzt freigeben
                      </Link>
                    </>
                  )}
                  .{' '}
                </span>
              )}
              {openPeriods > 0 && <span>{openPeriods} {openPeriods === 1 ? 'Monat' : 'Monate'} noch offen.</span>}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
