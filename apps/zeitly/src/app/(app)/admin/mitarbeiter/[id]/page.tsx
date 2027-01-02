import Link from 'next/link';
import { keepsDatesOf, listContractDates } from '@/lib/contract-dates';
import { ContractDates } from './ContractDates';
import { balanceToDate } from '@/domain/workday';
import { onlyHours } from '@/domain/rules';
import { notFound } from 'next/navigation';
import { agreedOn, beyondText, beyondWeek } from '@/domain/contract';
import { getDb } from '@/db/client';
import { requireSession, sessionContext, hasRole } from '@/lib/auth';
import { getTimer, getUser, isFrozenStatus, isLockedStatus, listAbsences, listUsers, recordsTime, visibleUsers } from '@/lib/repo';
import { clockBlocksMonth } from '@/lib/periods';
import { evaluateUserMonth, prevMonth } from '@/lib/period';
import { canCountersign, countersignedAt, needsCountersign } from '@/lib/countersign';
import { submittedLabel } from '@/lib/export/common';
import { contractVersion, orgRules, userEmployment } from '@/lib/org';
import { toISODate, weekStart } from '@/domain/time';
import { missingRuns, partlyCovered } from '@/domain/open-points';
import { averagingEnd } from '@/domain/averaging';
import { flexLimits } from '@/domain/flex';
import { ABSENCE_LABELS, averagingText, careLeaveText, flexText, fmtDate, fmtDateTime, fmtH, fmtMonth, fmtRange, PERIOD_LABELS } from '@/lib/format';
import { Badge, Card, PageHeader, SeverityBadge, Stat } from '@/components/ui';
import { CorrectionList } from '@/components/CorrectionList';
import { DayList } from '@/components/DayList';
import { EmployeeForm } from '../EmployeeForm';
import { AbsenceDecision, PeriodActions } from '../../freigaben/Actions';
import { AccountBookings, OvertimeDecision } from '../../TimeAccount';
import { SettlementList } from '@/components/SettlementList';
import { ownChoice, settlementLines } from '@/lib/settlement-text';
import { AbsenceForm } from '@/app/(app)/app/abwesenheiten/AbsenceForm';
import { AbsenceTable } from '@/app/(app)/app/abwesenheiten/AbsenceTable';
import { OnboardingPanel } from './OnboardingPanel';
import { ReviewButton } from './ReviewButton';
import { RemovePerson } from './RemovePerson';
import { recordsOf } from '@/lib/remove-person';
import { RetentionHold } from './RetentionHold';
import { EndAccess } from '../../OpenPoints';
import { VacationAccount } from './VacationAccount';
import { correctionView, listCorrections } from '@/lib/correction-store';
import { removalOf } from '@/lib/corrections';
import { trialOf } from '@/lib/trial';
import { listDepartments } from '@/lib/departments';
import { careLeave, listVacationBookings, unpaidShare, vacationSwitch, vacationTable } from '@/lib/vacation';
import { vacationReminders } from '@/lib/vacation-reminders';
import { loadOnboardingForAdmin } from '@/lib/onboarding';
import { usesClock } from '@/lib/repo';
import { listTablets, pinSince } from '@/lib/tablet';
import { PinControl } from '@/components/TabletPins';
import { JoinLink } from '../JoinLink';
import { CallLink } from '@/components/CallLink';
import { LeavingFigures } from '@/components/LeavingCard';
import { lastMonth, leavingOf } from '@/lib/leaving';
import { formerStays } from '@/lib/stays';
import { ComesBack } from './ComesBack';
import { PlacesProvider } from '@/components/places';
import { FillDays } from '@/components/FillDays';
import { PlanAdopt } from '@/components/PlanAdopt';
import { lastTimes } from '@/lib/fill-days';
import { blankUnplanned, missingOf, openRequests, problemsOf, unplannedText, workedUnplanned } from '@/lib/open-points';
import { planForDays } from '@/lib/roster';
import { orgPlaces, placeToday } from '@/lib/places';
import { badWeather } from '@/lib/bad-weather';
import { ReadAfterTrial } from '@/components/after-trial';

export const dynamic = 'force-dynamic';

export default async function EmployeeDetail({ params, searchParams }: { params: { id: string }; searchParams: { m?: string; tab?: string; eintragen?: string } }) {
  const s = await requireSession('manager');
  const { rules } = sessionContext(s);
  const db = await getDb();
  const user = await getUser(db, s.org.id, params.id);
  if (!user) notFound();
  const visible = await visibleUsers(db, s.user, { includeInactive: true });
  if (!visible.some((u) => u.id === user.id)) notFound();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const m = /^\d{4}-\d{2}$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const year = Number(m.slice(0, 4));
  const month = Number(m.slice(5, 7));
  const evaluated = await evaluateUserMonth(db, s.org, user, year, month);
  const { summary, period, projects } = evaluated;
  const flex = flexLimits(orgRules(evaluated.org), evaluated.employment, year, month);
  const evenBy = averagingEnd(orgRules(evaluated.org), evaluated.employment, year, month);
  const clock = await getTimer(db, user.id);
  const emp = userEmployment(user, rules);
  const [py, pm] = prevMonth(year, month);
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const canEditMaster = hasRole(s.user, 'admin');
  const questionnaire = canEditMaster && !s.org.trial_ends_at; // not part of the trial
  // an account for payroll has neither times nor vacation, unless the person worked here in another role before
  const noTimes = canEditMaster && user.role === 'payroll' && !(await db.query(`select 1 from zt_time_entries where user_id = $1 and deleted_at is null union all select 1 from zt_absences where user_id = $1 and deleted_at is null union all select 1 from zt_periods where user_id = $1 limit 1`, [user.id])).rows.length;
  const tab = noTimes ? 'stammdaten' : searchParams.tab === 'urlaub' || (searchParams.tab === 'stammdaten' && canEditMaster) || (searchParams.tab === 'onboarding' && questionnaire) ? searchParams.tab : 'zeiten';
  const ob = tab === 'onboarding' ? await loadOnboardingForAdmin(db, s.org, user.id) : null;
  const managers = (await listUsers(db, s.org.id)).filter((u) => ['owner', 'admin', 'manager'].includes(u.role)).map((u) => ({ id: u.id, name: u.name }));
  const absences = tab === 'zeiten' ? await listAbsences(db, s.org.id, user.id, summary.from, '9999-12-31') : [];
  const corrections = tab === 'zeiten' ? (await listCorrections(db, s.org.id, [user.id], { from: summary.from, to: summary.to })).map((c) => correctionView(c, s.user.id, tz, projects)) : [];
  const status = period?.status ?? 'open';
  const atTablet = tab === 'zeiten' && usesClock(user, s.org) && (!user.email || (await listTablets(db, s.org.id)).length > 0);
  const joinLink = user.email ? null : (await db.query<{ created_at: string }>(`select created_at from zt_join_links where user_id = $1 and expires_at > now()`, [user.id])).rows[0]?.created_at;
  const since = atTablet ? await pinSince(db, user.id) : null;
  const over = !!trialOf(s.org)?.over; // only to be read
  const asked = tab === 'zeiten' ? await openRequests(db, s.org.id, year, month) : [];
  const missing = !over && tab === 'zeiten' && user.active && user.role !== 'payroll' && recordsTime(user) ? missingOf(evaluated, asked, clock) : [];
  const blank = !over && tab === 'zeiten' && user.active && user.role !== 'payroll' && recordsTime(user) ? blankUnplanned(evaluated, asked) : [];
  const fillable = [...missing, ...blank].sort();
  const free = workedUnplanned(evaluated);
  const early = evaluated.employment.recordsTime !== false && summary.days.some((d) => d.beforeAccount && d.workedMinutes > 0);
  const isCurrent = m === today.slice(0, 7);
  const plain = onlyHours(evaluated.employment, summary);
  const balance = isCurrent ? balanceToDate(summary, today) : summary.balanceEndMinutes; // as the person sees it
  const last = lastMonth(user);
  const former = tab === 'urlaub' ? (await leavingOf(db, s.org, formerStays(user), today)).reverse() : [];
  const [leaving] = last && (tab === 'urlaub' || (tab === 'zeiten' && last.year === year && last.month === month)) ? await leavingOf(db, s.org, [user], today) : [];
  const care = tab === 'urlaub' ? await careLeave(db, s.org, user, today) : null;
  const contract = agreedOn(evaluated.employment, summary.to);
  const beyond = summary.overtimeMinutes > 0 ? beyondWeek(contract, rules) : 0;
  const nonInfo = summary.violations.filter((v) => v.severity !== 'info');
  const plan = tab === 'zeiten' ? await planForDays(db, s.org, user.id, summary.from, summary.to, summary.days.flatMap((d) => d.entries)) : {};
  const adoptable = over || isLockedStatus(status) ? 0 : Object.values(plan).filter((day) => day.some((x) => x.adoptable)).length;

  return (
    <div>
      <PageHeader
        title={user.name}
        subtitle={
          <>
            {`${user.email ?? 'ohne E-Mail'}${user.personnel_no ? ' · ' + user.personnel_no : ''}${noTimes ? ' · Zugang für die Lohnverrechnung' : ` · ${emp.freelance ? 'freier Vertrag' : `${fmtH(agreedOn(emp, today).weeklyMinutes)}/Woche`}`}`}
            {user.phone && <> · <CallLink phone={user.phone} name={user.name} /></>}
          </>
        }
        action={
          !noTimes && <div className="flex flex-wrap gap-1">
            <Link href={`/admin/mitarbeiter/${user.id}?m=${m}`} className={`tab ${tab === 'zeiten' ? 'tab-active' : ''}`}>
              Zeiten
            </Link>
            <Link href={`/admin/mitarbeiter/${user.id}?m=${m}&tab=urlaub`} className={`tab ${tab === 'urlaub' ? 'tab-active' : ''}`}>
              Urlaub
            </Link>
            {canEditMaster && (
              <>
                <Link href={`/admin/mitarbeiter/${user.id}?m=${m}&tab=stammdaten`} className={`tab ${tab === 'stammdaten' ? 'tab-active' : ''}`}>
                  Stammdaten
                </Link>
                {questionnaire && (
                  <Link href={`/admin/mitarbeiter/${user.id}?m=${m}&tab=onboarding`} className={`tab ${tab === 'onboarding' ? 'tab-active' : ''}`}>
                    Onboarding
                  </Link>
                )}
              </>
            )}
          </div>
        }
      />
      {tab === 'onboarding' && ob ? (
        <OnboardingPanel
          userId={user.id}
          userName={user.name}
          payrollEmail={s.org.payroll_email}
          state={ob.state}
          profile={ob.profile ? { data: ob.profile.data as Record<string, Record<string, unknown>>, completeness: ob.profile.completeness, validation: ob.profile.validation, submittedAt: ob.profile.submitted_at, reviewedAt: ob.profile.reviewed_at, sentToPayrollAt: ob.profile.sent_to_payroll_at } : null}
          files={ob.files.map((f) => ({ id: f.id, kind: f.kind, filename: f.filename, mime: f.mime, size: f.size_bytes }))}
        />
      ) : tab === 'urlaub' ? (
        <div className="space-y-4">
          {leaving && (
            <Card title={`Austritt am ${fmtDate(leaving.endDate)}`}>
              <LeavingFigures l={leaving} />
            </Card>
          )}
          {care && care.days > 0 && (
            <Card title="Pflegefreistellung">
              <p className={`text-sm ${care.days > care.week ? 'text-amber-800' : 'text-muted'}`}>{careLeaveText(care)}</p>
            </Card>
          )}
          <VacationAccount building={badWeather(s.org)} firstYear={rules.firstYearVacation} userId={user.id} name={user.name} years={await vacationTable(db, s.org, user, today)} change={await vacationSwitch(db, s.org, user, today)} unpaid={await unpaidShare(db, s.org, user, today)} bookings={await listVacationBookings(db, s.org.id, [user.id])} reminders={(await vacationReminders(db, s.org.id, [user.id])).get(user.id)!} timeZone={s.org.time_zone} canEdit={canEditMaster && !(trialOf(s.org)?.over)} today={today} />
          {former.map((l) => (
            <Card key={l.endDate} title={`Frühere Beschäftigung bis ${fmtDate(l.endDate)}`}>
              <LeavingFigures l={l} />
            </Card>
          ))}
        </div>
      ) : tab === 'stammdaten' ? (
        <div className="space-y-4">
          <ReadAfterTrial>
            <EmployeeForm version={contractVersion(user)} initial={{ id: user.id, email: user.email ?? '', name: user.name, role: user.role, personnelNo: user.personnel_no ?? '', phone: user.phone ?? '', managerId: user.manager_id ?? '', departmentId: user.department_id ?? '', lang: user.lang ?? '', active: user.active, employment: emp }} managers={managers} departments={await listDepartments(db, s.org.id)} isOwner={s.user.role === 'owner'} selfId={s.user.id} settlesOvertime={!!rules.overtimeAccount} paysHolidays={!!rules.holidayPayFrom} rules={rules} />
          </ReadAfterTrial>
          {emp.endDate && emp.endDate < today && (user.role !== 'owner' || s.user.role === 'owner') && (
            <Card title="Wiedereintritt">
              <ComesBack id={user.id} name={user.name} endDate={emp.endDate} />
            </Card>
          )}
          {over && user.active && user.id !== s.user.id && (user.role !== 'owner' || s.user.role === 'owner') && (
            <Card title="Zugang">
              <EndAccess id={user.id} name={user.name} />
            </Card>
          )}
          {user.role !== 'payroll' && keepsDatesOf(s.user, user.id) && <ContractDates userId={user.id} name={user.name} startDate={emp.startDate} endDate={emp.endDate} today={today} dates={await listContractDates(db, s.org.id, [user.id])} />}
          <Card title="Datenauskunft">
            <p className="text-sm text-muted mb-3">
              Alles, was über {user.name} gespeichert ist, als ZIP-Datei (Art. 15 DSGVO). Für Personen ohne eigenen Zugang oder nach dem Austritt; wer sich anmelden kann, lädt sie selbst unter „Profil“ herunter.
            </p>
            <a className="btn-secondary btn-sm" href={`/api/export/person?userId=${user.id}`}>
              ZIP herunterladen
            </a>
          </Card>
          {user.id !== s.user.id && (user.role !== 'owner' || s.user.role === 'owner') && !over && !(await recordsOf(db, s.org.id, [user.id])).size && <RemovePerson id={user.id} name={user.name} />}
          <Card title="Löschsperre">
            <RetentionHold userId={user.id} name={user.name} reason={user.retention_hold ?? null} />
          </Card>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1">
              <div className="flex items-center gap-1 whitespace-nowrap">
                <Link className="btn-ghost btn-sm" aria-label={fmtMonth(py, pm)} href={`/admin/mitarbeiter/${user.id}?m=${py}-${String(pm).padStart(2, '0')}`}>
                  ‹
                </Link>
                <span className="font-semibold">{fmtMonth(year, month)}</span>
                <Link className="btn-ghost btn-sm" aria-label={fmtMonth(ny, nm)} href={`/admin/mitarbeiter/${user.id}?m=${ny}-${String(nm).padStart(2, '0')}`}>
                  ›
                </Link>
              </div>
              <Badge tone={status === 'approved' || status === 'exported' ? 'green' : status === 'submitted' ? 'blue' : 'gray'}>{PERIOD_LABELS[status]}</Badge>
              {period?.submitted_at && <span className="text-xs text-muted">eingereicht {submittedLabel(evaluated)}</span>}
              {countersignedAt(period) ? <span className="text-xs text-muted">gegengezeichnet {fmtDateTime(countersignedAt(period)!, tz)}</span> : needsCountersign(evaluated) && canCountersign(user) && <Badge tone="gray">Gegenzeichnung offen</Badge>}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <a className="btn-ghost btn-sm" href={`/api/export/journal?year=${year}&month=${month}&userId=${user.id}&inline=1`} target="_blank" rel="noreferrer">
                PDF
              </a>
              <ReviewButton userId={user.id} year={year} month={month} />
              {user.id !== s.user.id || hasRole(s.user, 'admin') ? <PeriodActions userId={user.id} year={year} month={month} canReopen={hasRole(s.user, 'admin')} status={status} problems={problemsOf(summary)} /> : null}
            </div>
          </div>
          {evaluated.keptTerms && <p className="text-sm text-muted bg-white border border-line rounded-lg p-3">Wieder geöffnet: Es gelten weiter Vertrag und Einstellungen von der Freigabe.</p>}
          {!isFrozenStatus(status) && clockBlocksMonth(clock, year, month, tz) && <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">Es läuft eine Uhr seit {fmtDateTime(clock.started_at, tz)}. Der Monat kann erst abgeschlossen werden, wenn ausgestempelt ist.</p>}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {!plain && <Stat label="Soll" value={fmtH(summary.targetMinutes)} />}
            <Stat label="Ist" value={fmtH(summary.workedMinutes)} hint={summary.creditMinutes ? `+ ${fmtH(summary.creditMinutes)} Gutschrift` : undefined} />
            {!plain && <Stat label={isCurrent ? 'Saldo bis gestern' : 'Saldo Monatsende'} value={fmtH(balance, true)} hint={`Start ${fmtH(summary.balanceStartMinutes, true)}${summary.balanceCorrectionMinutes ? ` · davon Korrektur Vormonate ${fmtH(summary.balanceCorrectionMinutes, true)}` : ''}`} tone={balance < 0 ? 'bad' : 'good'} />}
            {!plain && <Stat label="Überstunden" value={fmtH(summary.overtimeMinutes)} hint={summary.mehrarbeitMinutes ? `Mehrarbeit ${fmtH(summary.mehrarbeitMinutes)}` : undefined} />}
          </div>
          {flex && <p className="text-sm text-muted">{flexText(flex)}</p>}
          {evenBy && <p className="text-sm text-muted">{averagingText(evenBy)}</p>}
          {beyond > 0 && (
            <p className="text-sm text-muted" data-testid="beyond-week">
              {beyondText(contract, rules)}{' '}
              {canEditMaster && (
                <Link href="/admin/einstellungen#regeln" className="underline">
                  Arbeitszeitregeln ansehen
                </Link>
              )}
            </p>
          )}
          {free.length > 0 && !evaluated.employment.freelance && !isLockedStatus(status) && (
            <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3" data-testid="unplanned">
              {unplannedText(free)}: Die Soll-Zeit kommt aus dem Dienstplan, ohne ihn zählt jede Stunde als Plus.{' '}
              <Link href={`/admin/dienstplan?w=${weekStart(free[0])}`} className="underline">Schichten nachtragen</Link>
              {canEditMaster && <> oder unter <Link href={`/admin/mitarbeiter/${user.id}?m=${m}&tab=stammdaten`} className="underline">Stammdaten</Link> auf die Wochenstunden des Vertrags umstellen</>}.
            </p>
          )}
          {early && !plain && (
            <p className="text-sm text-amber-900 bg-amber-50 border border-amber-200 rounded-lg p-3" data-testid="before-account">
              Das Zeitkonto beginnt am {fmtDate(evaluated.employment.trackingStart!)}. Zeiten davor stehen im Nachweis, ändern den Saldo aber nicht.
              {canEditMaster && !isFrozenStatus(status) && <> Soll es früher beginnen, ändere „Zeiterfassung ab“ unter <Link href={`/admin/mitarbeiter/${user.id}?m=${m}&tab=stammdaten`} className="underline">Stammdaten</Link>.</>}
            </p>
          )}
          {!plain && evaluated.employment.recordsTime !== false && user.role !== 'payroll' && (canEditMaster || settlementLines(summary).length > 0) && (
            <Card
              title="Zeitkonto"
              action={
                summary.settlement && !isFrozenStatus(status) && summary.overtimeMinutes + summary.mehrarbeitMinutes > 0 && (canEditMaster || user.id !== s.user.id) ? (
                  <OvertimeDecision key={`${m}-${summary.settlement.decided}`} userId={user.id} year={year} month={month} name={user.name} settlement={summary.settlement} hours={{ ot50: summary.overtime50Minutes, ot100: summary.overtime100Minutes, extra: summary.mehrarbeitMinutes }} ownChoice={ownChoice(summary)} />
                ) : undefined
              }
            >
              <SettlementList summary={summary} />
              {canEditMaster && <AccountBookings key={m} userId={user.id} year={year} month={month} bookings={summary.bookings ?? []} settling={!!summary.settlement} closed={isFrozenStatus(status)} />}
            </Card>
          )}
          {leaving && (
            <Card title={`Austritt am ${fmtDate(leaving.endDate)}`}>
              <LeavingFigures l={leaving} />
            </Card>
          )}
          {nonInfo.length > 0 && (
            <Card title={`Prüfung (${nonInfo.length})`}>
              <ul className="space-y-1 text-sm max-h-48 overflow-auto">
                {nonInfo.map((v, i) => (
                  <li key={i} className="flex items-start gap-2">
                    <SeverityBadge severity={v.severity} />
                    <span>
                      <a href={`#${v.date}`} className="font-medium tabular-nums underline">
                        {v.date.slice(8, 10)}.{v.date.slice(5, 7)}.
                      </a>{' '}
                      {v.message} <span className="text-muted">({v.legalRef})</span>
                    </span>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {corrections.length > 0 && (
            <Card title="Korrekturanträge">
              <CorrectionList items={corrections} />
              {corrections.some((c) => c.status === 'open') && (
                <Link className="text-sm underline" href="/admin/freigaben">
                  Unter Freigaben entscheiden
                </Link>
              )}
            </Card>
          )}
          {!over && tab === 'zeiten' && user.active && !user.email && user.role === 'employee' && canEditMaster && (
            <Card title="Zugang am eigenen Handy">
              <p className="text-sm text-muted mb-3">Über den Link trägt die Person ihre E-Mail-Adresse selbst ein und kann sich danach anmelden.</p>
              <JoinLink userId={user.id} name={user.name} phone={user.phone ?? null} sent={joinLink ? fmtDateTime(joinLink, tz) : null} />
            </Card>
          )}
          {atTablet && (
            <Card title="Stempeln am gemeinsamen Tablet">
              <PinControl userId={user.id} since={since && fmtDateTime(since, tz)} />
            </Card>
          )}
          {!over && (
            <Card title="Abwesenheit eintragen (für diese Person)">
              <AbsenceForm key={m} today={today} userId={user.id} gaps={missingRuns(summary.days, missing).map((r) => ({ from: r[0], to: r[r.length - 1] }))} />
            </Card>
          )}
          {absences.length > 0 && (
            <Card title={`Abwesenheiten ab ${fmtMonth(year, month)}`}>
              <AbsenceTable forTeam rows={absences} removal={await removalOf(db, s, user.id, absences)} decisions={user.id === s.user.id ? undefined : Object.fromEntries(absences.filter((a) => a.status === 'requested').map((a) => [a.id, <AbsenceDecision key={a.id} id={a.id} text={`${user.name} · ${ABSENCE_LABELS[a.type]} · ${fmtRange(a.date_from, a.date_to)}`} />]))} />
            </Card>
          )}
          {adoptable > 1 && <PlanAdopt from={summary.from} to={summary.to < today ? summary.to : today} userId={user.id} label={`${adoptable} geplante Tage übernehmen`} small />}
          <PlacesProvider places={orgPlaces(s.org)}>
            {fillable.length > 1 && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="text-muted">{missing.length > 1 ? `An ${missing.length} Tagen fehlen Zeiten oder eine Abwesenheit.` : 'Gearbeitete Tage ohne Dienstplan auf einmal eintragen:'}</span>
                <FillDays start={searchParams.eintragen === '1'} days={missing} unsure={blank} half={partlyCovered(summary.days, missing)} last={await lastTimes(db, s.org, user.id, fillable)} projects={projects.filter((p) => p.active).map((p) => ({ id: p.id, code: p.code, name: p.name }))} recordMode={evaluated.employment.recordMode} place={await placeToday(db, s.org, user.id, undefined)} userId={user.id} />
              </div>
            )}
            <DayList plain={plain} days={summary.days} projects={projects} recordMode={evaluated.employment.recordMode} timeZone={evaluated.org.time_zone} locked={over || (isLockedStatus(status) && status !== 'submitted')} today={today} userId={user.id} compact plan={plan} ask={!over} corrections={corrections.filter((c) => c.status === 'open')} />
          </PlacesProvider>
        </div>
      )}
    </div>
  );
}
