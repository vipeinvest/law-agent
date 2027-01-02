import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getDb } from '@/db/client';
import { hasRole, requireSession } from '@/lib/auth';
import { weekPlan } from '@/lib/roster';
import { openShifts } from '@/lib/replacement';
import { listOpenShifts } from '@/lib/open-shifts';
import { companyBudget, hourlyRate, departmentsOf, listDepartments, pieceOf, surchargeOf, worksFor } from '@/lib/departments';
import { listProjects } from '@/lib/repo';
import { listTemplates, type ShiftRow } from '@/lib/repo-v2';
import { fixedDays } from '@/lib/fixed-days';
import { guestsOf } from '@/lib/guests';
import { staffingWeek } from '@/lib/staffing';
import { sumOfBudgets } from '@/domain/budget';
import { dailyTargetMinutes } from '@/domain/workday';
import { rulesOn } from '@/domain/farm';
import { isYouth } from '@/domain/youth';
import { bareHoliday, holidayMap, yearsInRange } from '@/domain/holidays';
import { contractOn, contractsBetween } from '@/domain/contract';
import { contractAt } from '@/domain/stays';
import { contractVersion, orgRules, userEmployment, type UserRow } from '@/lib/org';
import { addDays, eachDay, isoWeekday, isoWeekKey, toISODate, weekStart } from '@/domain/time';
import { dutyHours, fmtDate, fmtDateTime } from '@/lib/format';
import { listDuties } from '@/lib/oncall';
import { PageHeader } from '@/components/ui';
import { StandsIn } from '../StandsIn';
import { FixedDays } from './FixedDays';
import { Planner } from './Planner';
import { JoinRoster } from './JoinRoster';
import { PrintPlan } from './PrintPlan';
import { lastPlaces, orgPlaces, startPlace } from '@/lib/places';
import { PlacesProvider } from '@/components/places';

export const dynamic = 'force-dynamic';

export default async function RosterPage({ searchParams }: { searchParams: { w?: string; ersatz?: string; abt?: string } }) {
  const s = await requireSession('manager');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const monday = weekStart(/^\d{4}-\d{2}-\d{2}$/.test(searchParams.w ?? '') ? searchParams.w! : addDays(today, 7));
  const [plan, open, openBefore, allProjects, templates, allDepartments] = await Promise.all([weekPlan(db, s, monday), openShifts(db, s, monday, addDays(monday, 6)), listOpenShifts(db, s, addDays(monday, -7), addDays(monday, -1)), listProjects(db, s.org.id, false), listTemplates(db, s.org.id), listDepartments(db, s.org.id)]);
  const usual = await lastPlaces(db, s.org, plan.users.map((u) => u.id), addDays(monday, 6));
  const duties = Object.fromEntries((await listDuties(db, s.org.id, plan.users.map((u) => u.id), monday, addDays(monday, 6))).map((d) => [`${d.userId} ${d.date}`, dutyHours(d)]));
  const guests = await guestsOf(db, s, monday, addDays(monday, 6));
  const staffing = await staffingWeek(db, s, monday);
  const counts = worksFor(s.org, allDepartments);
  /** The department a shift counts for. */
  const worksAt = (x: ShiftRow) => counts(x, plan.users.find((u) => u.id === x.user_id)?.department_id);
  const extra = surchargeOf(s.org, yearsInRange(monday, addDays(monday, 6)));
  const projects = allProjects.filter((p) => p.active);
  const offered = (id: string | null) => projects.find((p) => p.id === id)?.id ?? null;
  const projectNames = Object.fromEntries(allProjects.map((p) => [p.id, p.name]));
  const drafts = plan.shifts.filter((x) => x.status === 'draft').length + plan.outdated.filter((x) => !plan.shifts.some((y) => y.id === x.id)).length;
  // cost rates are salary-like data: only admin/owner see amounts, managers plan in hours
  const canSeeCost = hasRole(s.user, 'admin');
  const fixed = canSeeCost ? await fixedDays(db, s, monday) : [];
  const budgetWeekly = companyBudget(s.org);
  const { departments: shown, department } = departmentsOf(allDepartments, [...plan.users, ...open.map((x) => ({ department_id: x.countsFor })), ...plan.shifts.map((x) => ({ department_id: worksAt(x) })), ...guests.map((x) => ({ department_id: x.departmentId }))], searchParams.abt);
  const departments = shown.map((d) => ({ id: d.id, name: d.name, weeklyBudget: canSeeCost ? d.weeklyBudget : null }));
  const week = (w: string) => `/admin/dienstplan?w=${w}${department ? `&abt=${department}` : ''}`;
  /** Hours of the week; with a change of contract in it, each day counts by its own. */
  const contractOf = (u: UserRow) => {
    const emp = contractAt(userEmployment(u, orgRules(s.org)), monday);
    const contracts = contractsBetween(emp, monday, addDays(monday, 6)).map((c) => c.contract);
    const weeklyMinutes = contracts.length === 1 ? contractOn(emp, monday).weeklyMinutes : Array.from(eachDay(monday, addDays(monday, 6))).reduce((sum, d) => sum + dailyTargetMinutes(contractOn(emp, d), isoWeekday(d)), 0);
    return { weeklyMinutes: Math.round(weeklyMinutes), targetMode: contracts.some((c) => c.targetMode === 'plan') ? 'plan' : 'contract' };
  };

  const free = holidayMap(yearsInRange(monday, addDays(monday, 6)), orgRules(s.org).extraHolidays);
  const holidays = Object.fromEntries(plan.days.flatMap((d) => (free.has(d) ? [[d, { name: bareHoliday(free.get(d)!.name)!, statutory: free.get(d)!.statutory }]] : [])));
  const inView = (userId: string) => !department || plan.users.find((u) => u.id === userId)?.department_id === department || plan.shifts.some((x) => x.user_id === userId && worksAt(x) === department);
  // a shift during an approved day off or after the last day of work does not take place
  const paper = plan.shifts.filter((x) => inView(x.user_id) && !((plan.users.find((u) => u.id === x.user_id)?.employment?.endDate ?? '9999') < x.date) && !plan.absences.some((a) => a.user_id === x.user_id && a.status === 'approved' && !a.half_day && a.date_from <= x.date && a.date_to >= x.date));

  const paperGuests = guests.filter((g) => !g.away && (!department || g.departmentId === department));

  return (
    <div>
      <PageHeader
        title={`Dienstplan ${isoWeekKey(monday).replace('-W', ' · KW ')}`}
        subtitle={`${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))} · ${plan.shifts.length || drafts ? `${plan.shifts.length} ${plan.shifts.length === 1 ? 'Schicht' : 'Schichten'}${drafts ? ` · ${drafts} unveröffentlicht` : ' · veröffentlicht'}` : 'noch keine Schichten'}${open.length ? ` · ${open.length} offen` : ''}`}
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
      <StandsIn s={s} />
      {fixed.length > 0 && <FixedDays monday={monday} people={fixed} />}
      <PlacesProvider places={orgPlaces(s.org)}>
        <Planner
          key={monday}
          monday={monday}
          days={plan.days}
          holidays={holidays}
          today={today}
          departments={departments}
          department={department}
          users={plan.users.map((u) => ({ id: u.id, name: u.name, departmentId: u.department_id, youth: isYouth(u.employment ?? {}, monday), casual: !!u.employment?.casual, ...contractOf(u) }))}
          shifts={plan.shifts.map((x) => ({ id: x.id, userId: x.user_id, departmentId: worksAt(x), date: x.date, start: x.start_time, end: x.end_time, breakMinutes: x.break_minutes, location: x.location, projectId: x.project_id, note: x.note, needs: x.needs, status: x.status, changed: !!x.published, adopted: !!x.adopted_entry_id, ...(canSeeCost && { extra: extra(plan.users.find((u) => u.id === x.user_id) ?? null, { ...pieceOf(x, s.org.time_zone), others: plan.shifts.filter((o) => o !== x && o.user_id === x.user_id).map((o) => pieceOf(o, s.org.time_zone)) }) }) }))}
          open={open.map((x) => ({ ...x, ...(canSeeCost && { extra: extra(null, pieceOf({ date: x.date, start_time: x.start, end_time: x.end, break_minutes: x.breakMinutes, location: x.location }, s.org.time_zone), x.countsFor) }) }))}
          outdated={plan.outdated}
          drafts={drafts}
          printable={paper.length + paperGuests.length > 0}
          projects={projects.map((p) => ({ id: p.id, code: p.code, name: p.name, color: p.color }))}
          projectNames={projectNames}
          templates={templates.map((t) => ({ id: t.id, name: t.name, start: t.start_time, end: t.end_time, breakMinutes: t.break_minutes, location: startPlace(s.org, t.location), projectId: offered(t.project_id), color: t.color, needs: t.needs, second: t.second_start && t.second_end ? { start: t.second_start, end: t.second_end, breakMinutes: t.second_break_minutes, ...(t.second_location && { location: startPlace(s.org, t.second_location), projectId: offered(t.second_project_id) }) } : null }))}
          qualifications={plan.qualifications}
          held={plan.held}
          prevWeekCount={plan.prevWeekCount + openBefore.length}
          absences={plan.absences.map((a) => ({ userId: a.user_id, from: a.date_from, to: a.date_to, type: a.type, status: a.status, halfDay: a.half_day, minutes: a.minutes }))}
          availability={plan.availability}
          duties={duties}
          usual={usual}
          guests={guests}
          staffing={staffing.rules}
          gaps={staffing.gaps.filter((g) => g.date >= today)}
          staffed={allDepartments.filter((d) => canSeeCost || departments.some((x) => x.id === d.id)).map((d) => ({ id: d.id, name: d.name }))}
          replace={/^[0-9a-f-]{36}$/.test(searchParams.ersatz ?? '') ? searchParams.ersatz! : null}
          canAllowWeekend={canSeeCost && !orgRules(s.org).weekendWork}
          canAllowYouth={canSeeCost && !orgRules(s.org).youthHospitality && (s.org.settings.trade ?? 'Gastgewerbe') === 'Gastgewerbe'}
          canAllowShifts={canSeeCost && !orgRules(s.org).youthShifts && s.org.settings.trade !== 'Gastgewerbe'}
          farm={orgRules(s.org).farm ? ((days) => ({ day: Math.max(...days.map((r) => r.maxDailyMinutes)), week: days[0].maxWeeklyMinutes }))([0, 1, 2, 3, 4, 5, 6].map((i) => rulesOn(orgRules(s.org), addDays(monday, i)))) : null}
          askSplit={canSeeCost && s.org.settings.trade === 'Gastgewerbe' && !orgRules(s.org).splitRestFor.length}
          canSeeCost={canSeeCost}
          costs={canSeeCost ? Object.fromEntries(plan.users.map((u) => [u.id, hourlyRate(u)])) : {}}
          budgetWeekly={canSeeCost ? budgetWeekly : null}
          departmentsBudget={canSeeCost ? sumOfBudgets(allDepartments, plan.shifts.map(worksAt)) : null}
        />
      </PlacesProvider>
      {canSeeCost && s.user.employment?.recordsTime === false && <JoinRoster version={contractVersion(s.user)} id={s.user.id} employment={{ ...userEmployment(s.user, orgRules(s.org)), ...(orgRules(s.org).defaultByRoster ? { targetMode: 'plan' as const } : {}), recordsTime: true, trackingStart: today }} />}
      <PrintPlan
        company={s.org.name}
        title={`Dienstplan KW ${Number(isoWeekKey(monday).slice(-2))}, ${fmtDate(monday)} – ${fmtDate(addDays(monday, 6))}`}
        department={departments.find((d) => d.id === department)?.name ?? null}
        days={plan.days}
        holidays={holidays}
        users={[...plan.users, ...paperGuests.filter((g, i) => paperGuests.findIndex((x) => x.userId === g.userId) === i).map((g) => ({ id: g.userId, name: g.name }))]}
        shifts={[...paper.map((x) => ({ id: x.id, userId: x.user_id, date: x.date, start: x.start_time, end: x.end_time, location: x.location, project: projectNames[x.project_id ?? ''] })), ...paperGuests]}
        unpublished={paper.some((x) => x.status === 'draft') || plan.outdated.some((x) => inView(x.userId))}
        printedAt={fmtDateTime(new Date().toISOString(), s.org.time_zone)}
        places={orgPlaces(s.org)}
      />
    </div>
  );
}
