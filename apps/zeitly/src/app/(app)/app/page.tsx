import { callName } from '@/domain/names';
import type { ReactNode } from 'react';
import { NewNotices } from '@/components/Notices';
import { noticesFor } from '@/lib/notices';
import { NewDocuments } from '@/components/Documents';
import { documentsFor } from '@/lib/documents';
import { monthsToConfirm } from '@/lib/countersign';
import Link from 'next/link';
import { missingOf, openRequests, isForgotten } from '@/lib/open-points';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { hasRole, requireSession, sessionContext } from '@/lib/auth';
import { evaluateUserMonth, monthDue, prevMonth } from '@/lib/period';
import { vacationYear } from '@/lib/vacation';
import { getTimer, isLockedStatus, listEntriesOf, listProjects } from '@/lib/repo';
import { clockSoFar, timerState } from '@/lib/timer';
import { isDriver } from '@/domain/driver';
import { daysWorked } from '@/domain/crew-parts';
import { countsAsWork, liveHints, onlyHours } from '@/domain/rules';
import { isYouth } from '@/domain/youth';
import { longestPause } from '@/domain/pauses';
import { balanceToDate } from '@/domain/workday';
import { rulesOn } from '@/domain/farm';
import { formatMinutes, isoWeekKey, toISODate, zonedParts } from '@/domain/time';
import { shiftAtHand, weekOfDays } from '@/domain/today';
import { fmtBreaks, fmtDate, fmtDateLong, fmtDays, ofDays, fmtH, fmtMonth, fmtTime, noteText, placeText, targetHint, TYPE_LABELS } from '@/lib/format';
import type { T } from '@/i18n/core';
import { rich } from '@/i18n/rich';
import { getT } from '@/i18n/server';
import { Badge, Card, SeverityBadge, Stat } from '@/components/ui';
import { TimerCard } from './TimerCard';
import { ShiftOffers } from './ShiftOffers';
import { dutyBlocks } from '@/domain/oncall';
import { ownDuties } from '@/lib/oncall';
import { DutyCard } from '@/components/DutyCard';
import { SwapQuestions } from './SwapQuestions';
import { offersFor } from '@/lib/replacement';
import { PlanAdopt } from '@/components/PlanAdopt';
import { calendarLink } from '@/lib/calendar-link';
import { expenseRules } from '@/domain/expenses';
import { journeyRules } from '@/domain/journeys';
import { tripRules } from '@/domain/trips';
import { Briefcase, Car, FileSignature, ReceiptText } from 'lucide-react';
import { SlipsWaiting } from '@/components/SlipsWaiting';
import { workSlips } from '@/lib/work-slips';
import { nextPlanned, planAround } from '@/lib/roster';
import { handovers } from '@/lib/handover';
import { restOver } from '@/lib/resting';
import { swapQuestions, swapsOn } from '@/lib/swaps';
import { listPublishedShifts } from '@/lib/repo-v2';
import { HandOver } from '@/components/HandOver';
import { SwapShift } from '@/components/SwapShift';
import { plannedStop } from '@/lib/clock';
import { addDays } from '@/domain/time';
import { orgPlaces, placeToday } from '@/lib/places';
import { trialOf } from '@/lib/trial';
import { PlacesProvider } from '@/components/places';

export const dynamic = 'force-dynamic';

export default async function HomePage({ searchParams }: { searchParams: { schicht?: string; tausch?: string } }) {
  const s = await requireSession();
  const t = await getT(s.user);
  const { rules, employment } = sessionContext(s);
  if (s.user.role === 'payroll') redirect('/admin/export');
  const journeys = journeyRules(s.org.settings).on;
  const receipts = expenseRules(s.org.settings).on;
  const slips = workSlips(s.org);
  const expenses = (tripRules(s.org.settings).on || journeys || receipts || slips) && (
    <div className="flex flex-wrap gap-2">
      {slips && (
        <Link href="/app/arbeitsscheine" className="btn-secondary w-full sm:w-auto">
          <FileSignature className="w-4 h-4" /> {t('Arbeitsscheine')}
        </Link>
      )}
      {tripRules(s.org.settings).on && (
        <Link href="/app/fahrten" className="btn-secondary w-full sm:w-auto">
          <Car className="w-4 h-4" /> {t('Fahrt mit dem eigenen Fahrzeug')}
        </Link>
      )}
      {journeys && (
        <Link href="/app/dienstreisen" className="btn-secondary w-full sm:w-auto">
          <Briefcase className="w-4 h-4" /> {t('Dienstreisen')}
        </Link>
      )}
      {receipts && (
        <Link href="/app/auslagen" className="btn-secondary w-full sm:w-auto">
          <ReceiptText className="w-4 h-4" /> {t('Auslagen')}
        </Link>
      )}
    </div>
  );
  const closed = !!trialOf(s.org)?.over; // the banner says why; nothing is offered that would be refused
  const running = await getTimer(await getDb(), s.user.id);
  if (employment.recordsTime === false && !running) return <NoTimeRecording notices={<>{expenses}<NewNotices notices={await noticesFor(await getDb(), s.org, s.user.id, { unread: true })} timeZone={s.org.time_zone} /><NewDocuments documents={await documentsFor(await getDb(), s.org.id, s.user.id, { unopened: true })} /></>} t={t} name={callName(s.user.name)} admin={hasRole(s.user, 'admin')} userId={s.user.id} />;
  const db = await getDb();
  const tz = s.org.time_zone;
  const asOf = new Date().toISOString(); // before reading, so that a later action on the device counts as newer
  const today = toISODate(new Date(), tz);
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7));
  const [vacation, timer, projects, current] = await Promise.all([vacationYear(db, s.org, s.user, year, today), getTimer(db, s.user.id), listProjects(db, s.org.id), evaluateUserMonth(db, s.org, s.user, year, month)]);
  const [py, pm] = prevMonth(year, month);
  const last = await evaluateUserMonth(db, s.org, s.user, py, pm);
  const lastMonthOpen = !closed && !isLockedStatus(last.period?.status) && monthDue(last);
  // a night shift belongs to the day it began, and would seem lost after clocking out this morning
  const yesterday = addDays(today, -1);
  const lastNight = [...last.summary.days, ...current.summary.days].find((d) => d.date === yesterday)?.entries.filter((e) => e.endAt && toISODate(e.endAt, tz) === today) ?? [];
  const booked = [...lastNight.map((e) => ({ ...e, night: true })), ...(current.summary.days.find((d) => d.date === today)?.entries ?? []).map((e) => ({ ...e, night: false }))];
  const ts = timerState(timer);
  const day = current.summary.days.find((d) => d.date === today);
  // a clock that was left running since the day before says nothing about today
  const onClock = timer && isForgotten(timer) ? { elapsedMinutes: 0, breakMinutes: 0 } : ts;
  const workedToday = (day?.workedMinutes ?? 0) + onClock.elapsedMinutes;
  const breaksToday = (day?.breakMinutes ?? 0) + onClock.breakMinutes;
  // travel without driving may go beyond the limits (§ 20b AZG)
  const rideNow = ts.type === 'ride' ? onClock.elapsedMinutes : 0;
  const ridesOn = (of: (d: { date: string }) => boolean) => (rules.travelCountsAsWork ? rideNow + [...last.summary.days, ...current.summary.days].reduce((n, d) => n + (of(d) ? (d.rideMinutes ?? 0) : 0), 0) : 0);
  const hints = liveHints(workedToday, breaksToday, rulesOn(rules, today), employment.gleitzeit, isYouth(employment, today) ? { longestBreakMinutes: longestPause([...(day?.entries ?? []).filter((e) => e.type !== 'oncall').sort((a, b) => (a.startAt ?? '').localeCompare(b.startAt ?? '')), ...clockSoFar(timer, asOf)]) } : undefined, day?.agreedMinutes, ridesOn((d) => d.date === today), isDriver(employment), !!employment.freelance);
  // for whoever is hired by the day, with what is on the clock
  const bookings = [...last.summary.days, ...current.summary.days].flatMap((d) => d.entries.filter((e) => countsAsWork(e, rules)).map((e) => ({ date: d.date, start_at: e.startAt, end_at: e.endAt })));
  const daysOfMonth = daysWorked([...bookings, ...(timer && onClock.elapsedMinutes > 0 ? [{ date: toISODate(timer.started_at, tz), start_at: timer.started_at, end_at: null }] : [])], `${today.slice(0, 7)}-01`, tz);
  const weekKey = isoWeekKey(today);
  const week = weekOfDays([...last.summary.days, ...current.summary.days], today);
  const weekWorked = week.workedMinutes + onClock.elapsedMinutes;
  // balance up to yesterday (today's target is still open)
  const balance = balanceToDate(current.summary, today);
  // hired for single days or with a free contract: no time account and no days of vacation that anybody keeps
  const casual = !!employment.casual || (!!employment.freelance && !employment.vacationDaysPerYear);
  const plain = casual || onlyHours(employment, current.summary);
  const todaysViolations = day?.violations.filter((v) => v.severity !== 'info') ?? [];
  const monthErrors = current.summary.violations.filter((v) => v.severity === 'error');
  const missing = closed ? [] : missingOf(current, await openRequests(db, s.org.id, year, month), timer);
  const { hour } = zonedParts(new Date(), tz);
  const greeting = hour < 11 ? t('Guten Morgen') : hour < 17 ? t('Hallo') : t('Guten Abend');
  const plan = await planAround(db, s.org, s.user.id, today);
  const planned = timer && isForgotten(timer) ? plannedStop(Object.entries(plan).flatMap(([date, list]) => list.filter((p) => !p.absent).map((p) => ({ ...p, date }))), timer.started_at, tz, (await listEntriesOf(db, s.org.id, [s.user.id], addDays(toISODate(timer.started_at, tz), -1), toISODate(timer.started_at, tz))).map((e) => ({ startAt: e.start_at, endAt: e.end_at, breakMinutes: e.break_minutes }))) : null;
  const todayPlan = plan[today] ?? [];
  const shift = shiftAtHand(plan[yesterday] ?? [], todayPlan, asOf);
  const place = await placeToday(db, s.org, s.user.id, shift?.location);
  const firstAdoptable = todayPlan.find((p) => p.adoptable); // its button takes over every shift that is over
  const rest = timer || closed ? null : await restOver(db, s.org, s.user, plan, asOf);
  if (rest) hints.push(t('Ruhezeit: Bitte fang erst ab {time} wieder an.', { time: `${toISODate(rest, tz) === today ? '' : `${fmtDate(toISODate(rest, tz), { weekday: true, year: false }, t)}, `}${fmtTime(rest, tz)}` }));
  const ahead = await nextPlanned(db, s.org, s.user.id, today);
  const nextPlanDate = ahead?.date;
  const nextShifts = nextPlanDate && !closed ? await listPublishedShifts(db, s.org.id, nextPlanDate, nextPlanDate, s.user.id) : [];
  const [giveAway, swaps] = [await handovers(db, s.org, s.user, nextShifts), await swapsOn(db, s.org, s.user, nextShifts)];
  const offers = closed ? [] : await offersFor(db, s, searchParams.schicht);
  const questions = closed ? [] : await swapQuestions(db, s, searchParams.tausch);
  const notices = await noticesFor(db, s.org, s.user.id, { unread: true });
  const toConfirm = await monthsToConfirm(db, s);
  // what is over and not taken over yet, and the next stretch when it begins within two weeks
  const known = await ownDuties(db, s, addDays(today, -35), addDays(today, 28));
  const next = dutyBlocks(known.filter((d) => d.state === 'ahead'))[0];
  const duties = [...known.filter((d) => d.state === 'due'), ...(next && next.from <= addDays(today, 14) ? next.days : [])];
  const openPast = Object.keys(plan).filter((d) => d < today && plan[d].some((p) => p.adoptable)).sort();

  return (
    <div className="space-y-4">
      <div>
        <p className="text-sm text-muted first-letter:uppercase">{fmtDateLong(today, t)}</p>
        <h1 className="text-2xl font-bold tracking-tight">
          {greeting}, {callName(s.user.name)}
        </h1>
      </div>

      <ShiftOffers offers={offers} />
      <SwapQuestions questions={questions} />

      {(!closed || timer) && (
        <PlacesProvider places={orgPlaces(s.org)}>
          <TimerCard over={closed} userId={s.user.id} timeZone={tz} initial={{ ...ts, asOf }} projects={projects.map((p) => ({ id: p.id, code: p.code, name: p.name, color: p.color }))} recordMode={employment.recordMode} todayDate={today} hints={hints} workedTodayMinutes={day?.workedMinutes ?? 0} place={place} shift={shift && { id: shift.shiftId, projectId: projects.find((p) => p.id === shift.projectId)?.id ?? null }} planned={planned} />
        </PlacesProvider>
      )}

      {expenses}
      {slips && <SlipsWaiting userId={s.user.id} />}
      <DutyCard duties={duties} over={closed} t={t} />
      <NewNotices notices={notices} timeZone={tz} />
      <NewDocuments documents={await documentsFor(db, s.org.id, s.user.id, { unopened: true })} />

      {(todayPlan.length > 0 || nextPlanDate || openPast.length > 0) && (
        <Card title={t('Dienstplan')}>
          <div className="text-sm space-y-2">
            {todayPlan.map((p) => (
              <div key={p.shiftId} className="flex items-center justify-between gap-3">
                <span className="tabular-nums">
                  {t('Heute geplant:')} <strong>{p.start} – {p.end}</strong> · {placeText(p.location, t)}
                  {p.project && ` · ${p.project}`}
                  {p.breakMinutes > 0 && ` · ${t('Pause {time}', { time: t('{n} min', { n: p.breakMinutes }) })}`}
                  {p.note && <span className="text-muted"> · {p.note}</span>}
                </span>
                {p.adopted ? <Badge tone="green">{t('gebucht')}</Badge> : p === firstAdoptable && !closed ? <PlanAdopt from={today} small /> : <Badge tone="gray">{p.absent ? t('abwesend') : p.adoptable ? t('vorbei') : t('offen')}</Badge>}
              </div>
            ))}
            {!todayPlan.length && <p className="text-muted">{t('Heute keine Schicht geplant.')}</p>}
            {ahead && (
              <p className="text-muted">
                {t('Nächste Schicht:')} {fmtDateLong(ahead.date, t)}, {ahead.shifts.map((p) => `${p.start} – ${p.end} · ${placeText(p.location, t)}${p.project ? ` · ${p.project}` : ''}${p.note ? ` · ${p.note}` : ''}`).join(' + ')}
              </p>
            )}
            {ahead &&
              ahead.shifts.filter((p) => giveAway[p.shiftId] || swaps[p.shiftId]).map((p) => {
                const own = { shiftId: p.shiftId, label: `${fmtDate(ahead.date, { weekday: true, year: false }, t)} ${p.start}–${p.end}`, times: ahead.shifts.length > 1 ? `${p.start}–${p.end}` : undefined };
                return (
                  <div key={p.shiftId} className="flex flex-wrap items-center gap-x-5 gap-y-2">
                    {giveAway[p.shiftId] && <HandOver {...own} view={giveAway[p.shiftId]} />}
                    {swaps[p.shiftId] && <SwapShift {...own} lines={swaps[p.shiftId]} />}
                  </div>
                );
              })}
            {!!ahead?.later.length && (
              <details open={!employment.weeklyMinutes} data-testid="later-shifts">
                <summary className="cursor-pointer text-muted">{t('Weitere Schichten ({n})', { n: ahead.later.length })}</summary>
                <ul className="mt-1 space-y-1">
                  {ahead.later.map((d) => (
                    <li key={d.date} className="[overflow-wrap:anywhere]">
                      <span className="whitespace-nowrap">{fmtDate(d.date, { weekday: true, year: false }, t)}</span> {d.shifts.map((p) => `${p.start}–${p.end} · ${p.project ?? placeText(p.location, t)}${p.note ? ` · ${p.note}` : ''}`).join(' + ')}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {nextPlanDate && !(await calendarLink(db, s.user.id)) && (
              <Link href="/app/profil" className="inline-block underline text-muted">
                {t('Schichten in den Handykalender')}
              </Link>
            )}
            {openPast.length > 0 && (
              <div className="flex items-center justify-between gap-3">
                <span>{openPast.length === 1 ? t('1 geplanter Tag der letzten Woche ohne Buchung.') : t('{n} geplante Tage der letzten Woche ohne Buchung.', { n: openPast.length })}</span>
                <Link href={`/app/woche?d=${openPast[0]}`} className="btn-ghost btn-sm">
                  {t('Ansehen')}
                </Link>
              </div>
            )}
          </div>
        </Card>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Stat label={t('Heute')} value={fmtH(workedToday)} hint={plain ? undefined : targetHint(day ?? { targetMinutes: 0, creditMinutes: 0 }, t)} />
        <Stat label={t('Diese Woche')} value={fmtH(weekWorked)} hint={plain ? undefined : targetHint(week, t)} tone={weekWorked - ridesOn((d) => isoWeekKey(d.date) === weekKey) > rulesOn(rules, today).maxWeeklyMinutes ? 'bad' : 'default'} />
        {plain && (
          <Stat label={t('Dieser Monat')} value={fmtH(current.summary.workedMinutes + (timer && toISODate(timer.started_at, tz).slice(0, 7) === today.slice(0, 7) ? onClock.elapsedMinutes : 0))} hint={fmtDays(daysOfMonth, t)} />
        )}
        {!casual && (
          <>
            {!plain && <Stat label={t('Zeitkonto')} value={formatMinutes(balance, { sign: true }) + ' h'} hint={t('Stand gestern')} tone={balance < -600 ? 'warn' : balance > 0 ? 'good' : 'default'} />}
            <Stat label={t('Urlaub offen')} value={vacation.unknown ? '–' : fmtDays(vacation.left, t)} hint={vacation.unknown ? t('Stand noch nicht eingetragen') : vacation.requested > 0 ? t('{days} beantragt, schon abgezogen', { days: fmtDays(vacation.requested, t) }) : t('{total} {year}', { total: ofDays(vacation.available - vacation.after, t), year })} />
          </>
        )}
      </div>

      {(todaysViolations.length > 0 || monthErrors.length > 0 || lastMonthOpen || missing.length > 0 || toConfirm.length > 0) && (
        <Card title={t('Zu erledigen')}>
          <ul className="space-y-2 text-sm">
            {lastMonthOpen ? (
              <li className="flex items-center justify-between gap-3">
                <span>{rich(t, 'Monat {month} noch nicht abgeschlossen.', { month: <strong>{fmtMonth(py, pm, t)}</strong> })}</span>
                <Link href={`/app/monat?m=${py}-${String(pm).padStart(2, '0')}`} className="btn-secondary btn-sm">
                  {t('Prüfen & einreichen')}
                </Link>
              </li>
            ) : null}
            {toConfirm.slice(0, 2).map((m) => (
              <li key={`${m.year}-${m.month}`} className="flex items-center justify-between gap-3">
                <span>{rich(t, '{month} ist freigegeben. Bitte prüfe, ob die Zeiten stimmen.', { month: <strong>{fmtMonth(m.year, m.month, t)}</strong> })}</span>
                <Link href={`/app/monat?m=${m.year}-${String(m.month).padStart(2, '0')}`} className="btn-secondary btn-sm shrink-0">
                  {t('Prüfen & bestätigen')}
                </Link>
              </li>
            ))}
            {toConfirm.length > 2 && <li className="text-muted">{toConfirm.length === 3 ? t('Danach wartet noch 1 früherer Monat.') : t('Danach warten noch {n} frühere Monate.', { n: toConfirm.length - 2 })}</li>}
            {missing.length > 0 && (
              <li className="flex items-center justify-between gap-3">
                <span>{missing.length === 1 ? t('An 1 Tag im {month} fehlen Zeiten.', { month: fmtMonth(year, month, t) }) : t('An {n} Tagen im {month} fehlen Zeiten.', { n: missing.length, month: fmtMonth(year, month, t) })}</span>
                <Link href="/app/monat" className="btn-secondary btn-sm">
                  {t('Ergänzen')}
                </Link>
              </li>
            )}
            {todaysViolations.map((v, i) => (
              <li key={i} className="flex items-start gap-2">
                <SeverityBadge severity={v.severity} />
                <span>{t.msg(v.message)}</span>
              </li>
            ))}
            {monthErrors.length > 0 && (
              <li className="flex items-center justify-between gap-3">
                <span>{monthErrors.length === 1 ? t('1 offene Auffälligkeit im {month}.', { month: fmtMonth(year, month, t) }) : t('{n} offene Auffälligkeiten im {month}.', { n: monthErrors.length, month: fmtMonth(year, month, t) })}</span>
                <Link href="/app/monat" className="btn-ghost btn-sm">
                  {t('Ansehen')}
                </Link>
              </li>
            )}
          </ul>
        </Card>
      )}

      <Card
        title={t('Heute gebucht')}
        action={
          !closed && (
            <Link href={`/app/woche?d=${today}#neu`} className="btn-ghost btn-sm">
              + {t('Nachtragen')}
            </Link>
          )
        }
      >
        {booked.length === 0 ? (
          <p className="text-sm text-muted">{t('Noch keine Buchung heute.')}</p>
        ) : (
          <ul className="divide-y divide-line">
            {booked.map((e) => {
              const proj = projects.find((p) => p.id === e.projectId);
              return (
                <li key={e.id} className="py-2 flex items-center justify-between gap-3 text-sm">
                  <div>
                    <div className="font-medium tabular-nums">
                      {e.night && `${t('gestern')} `}
                      {e.startAt ? `${fmtTime(e.startAt, tz)} – ${e.endAt ? fmtTime(e.endAt, tz) : '…'}` : `${formatMinutes(e.durationMinutes ?? 0)} h`}
                      {e.breakMinutes > 0 && <span className="text-muted font-normal"> · {fmtBreaks(e, tz, t)}</span>}
                    </div>
                    <div className="text-xs text-muted flex gap-2 flex-wrap">
                      <span>{t(TYPE_LABELS[e.type])}</span>
                      <span>· {placeText(e.location, t)}</span>
                      {proj && (
                        <span className="inline-flex items-center gap-1">
                          · <span className="w-2 h-2 rounded-full" style={{ background: proj.color || '#999' }} /> {proj.code}
                        </span>
                      )}
                      {e.note && <span>· {noteText(e, t)}</span>}
                      {e.night && <span>· {t('zählt zu gestern, dem Tag des Beginns')}</span>}
                    </div>
                  </div>
                  <Badge tone="gray">{e.source === 'timer' ? t('Stempel') : e.source === 'import' ? t('Import') : e.source === 'plan' ? t('Plan') : t('Manuell')}</Badge>
                </li>
              );
            })}
          </ul>
        )}
      </Card>
    </div>
  );
}

/** Owners and others who do not record their time: no clock, no target, no reminders. */
function NoTimeRecording({ t, name, admin, userId, notices }: { t: T; notices: ReactNode; name: string; admin: boolean; userId: string }) {
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold tracking-tight">{t('Hallo')}, {name}</h1>
      {notices}
      <Card title={t('Für dich ist keine Zeiterfassung aktiv')}>
        <p className="text-sm text-muted">{t('Du hast kein Soll und kein Zeitkonto und stehst nicht in den Teamlisten und Exporten.')}</p>
        {admin && (
          <div className="flex flex-wrap gap-2 mt-3">
            <Link href="/admin" className="btn-primary btn-sm">
              {t('Zum Team')}
            </Link>
            <Link href={`/admin/mitarbeiter/${userId}?tab=stammdaten`} className="btn-ghost btn-sm border border-line">
              {t('Eigene Zeiterfassung einschalten')}
            </Link>
          </div>
        )}
      </Card>
    </div>
  );
}
