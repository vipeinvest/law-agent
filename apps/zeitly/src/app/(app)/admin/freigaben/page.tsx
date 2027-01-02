import Link from 'next/link';
import { getDb } from '@/db/client';
import { requireSession, hasRole } from '@/lib/auth';
import { together } from '@/lib/batch';
import { isLockedStatus, listOrgAbsences, listProjects, listUsers, periodCols, visibleUsers, type AbsenceRow, type PeriodRow } from '@/lib/repo';
import { timeOffAccount } from '@/lib/time-off';
import { absenceLength, careLeave, vacationYears } from '@/lib/vacation';
import { canCountersign, countersignedAt, unconfirmed } from '@/lib/countersign';
import { evaluateOrgMonth, submittedLabel } from '@/lib/export/common';
import { listBackfillDifferences } from '@/lib/period-backfill';
import type { SnapshotDifference } from '@/lib/snapshot';
import { eachDay, toISODate, weekStart } from '@/domain/time';
import { onlyHours } from '@/domain/rules';
import { listDepartments } from '@/lib/departments';
import { isEmployed } from '@/lib/replacement';
import { listShifts } from '@/lib/repo-v2';
import { evaluateUserMonth, monthDue, prevMonth, type EvaluatedPeriod } from '@/lib/period';
import { withoutWaiting } from '@/lib/periods';
import { ABSENCE_LABELS, fmtDate, careLeaveText, fmtDays, fmtH, fmtMonth, fmtRange, timeOffParts, partOfDay } from '@/lib/format';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { listDeputies, listGaps, listLeaders } from '@/lib/deputies';
import { correctionNote, correctionText, listCorrections, touches } from '@/lib/correction-store';
import { canApply } from '@/lib/corrections';
import { missingOf, olderOpenMonths, openReasons, openRequests, problemsOf, reviewReasons, unplannedText, workedUnplanned } from '@/lib/open-points';
import { ChristmasOpen } from '../ChristmasOpen';
import { StandsIn } from '../StandsIn';
import { RemindAll, RemindButton } from '../OpenPoints';
import { Deputies } from './Deputies';
import { beyondUsual, ownChoice, paidMinutes, settlementShort } from '@/lib/settlement-text';
import { OvertimeDecision } from '../TimeAccount';
import { AbsenceDecision, ApproveClean, CorrectionDecision, PeriodActions } from './Actions';

export const dynamic = 'force-dynamic';

export default async function ApprovalsPage() {
  const s = await requireSession('manager');
  const db = await getDb();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  // people who left can still have months and requests waiting
  const users = await visibleUsers(db, s.user, { includeInactive: true });
  const userIds = users.map((u) => u.id);
  const { rows: waiting } = await db.query<PeriodRow>(
    `select ${periodCols('p')} from zt_periods p where p.org_id = $1 and p.status = 'submitted' and p.user_id = any($2::uuid[])`,
    [s.org.id, userIds],
  );
  waiting.sort((a, b) => a.year - b.year || a.month - b.month || userIds.indexOf(a.user_id) - userIds.indexOf(b.user_id));
  // submitted months can still be corrected: show today's figures, i.e. what would be approved
  const submitted = await together(db, waiting, async (d, p) => {
    const e = await evaluateUserMonth(d, s.org, users.find((u) => u.id === p.user_id)!, p.year, p.month);
    return { p, e, reasons: reviewReasons(e, missingOf(e, [])) };
  });
  const { rows: requests } = await db.query<AbsenceRow & { name: string }>(
    `select a.*, u.name from zt_absences a join zt_users u on u.id = a.user_id where a.org_id = $1 and a.status = 'requested' and a.deleted_at is null and a.user_id = any($2::uuid[]) order by a.date_from`,
    [s.org.id, userIds],
  );
  // what a decision needs: how many days it takes, what is left, and who else is away
  const yearsOf = (r: AbsenceRow) => (r.type === 'vacation' ? [...new Set([r.date_from, r.date_to].map((d) => Number(d.slice(0, 4))))] : []);
  const accounts = new Map(await Promise.all([...new Set(requests.flatMap(yearsOf))].map(async (y) => {
    const askers = new Set(requests.filter((r) => yearsOf(r).includes(y)).map((r) => r.user_id));
    return [y, await vacationYears(db, s.org, users.filter((u) => askers.has(u.id)), y, today)] as const;
  })));
  const around = requests.length ? await listOrgAbsences(db, s.org.id, requests[0].date_from, requests.map((r) => r.date_to).sort().at(-1)!) : [];
  const departments = new Map((await listDepartments(db, s.org.id)).map((d) => [d.id, d.name]));
  // of a department that several people lead, everybody sees only their own
  const elsewhere = new Set(requests.length ? (await listUsers(db, s.org.id)).filter((u) => u.role !== 'payroll' && !userIds.includes(u.id)).map((u) => u.department_id) : []);
  /** The day of a request on which the fewest people of the department are left. */
  const thinnestDay = (r: AbsenceRow) => {
    const department = users.find((u) => u.id === r.user_id)?.department_id;
    const team = users.filter((u) => department && u.department_id === department && u.role !== 'payroll' && u.active);
    if (team.length < 2) return null;
    const off = new Set(around.filter((a) => a.status !== 'rejected' && !a.half_day).flatMap((a) => Array.from(eachDay(a.date_from < r.date_from ? r.date_from : a.date_from, a.date_to > r.date_to ? r.date_to : a.date_to)).map((d) => `${a.user_id} ${d}`)));
    const byDay = Array.from(eachDay(r.date_from, r.date_to)).map((date) => {
      const all = team.filter((u) => isEmployed(s.org, u, date));
      return { date, all: all.length, left: all.filter((u) => u.id !== r.user_id && !off.has(`${u.id} ${date}`)).length };
    });
    const day = byDay.reduce((a, b) => (b.left < a.left ? b : a));
    return { ...day, name: `${departments.get(department!) ?? ''}${elsewhere.has(department!) ? ', nur dein Team' : ''}` };
  };
  const waitingFor = await together(db, requests, async (d, r) => {
    const user = users.find((u) => u.id === r.user_id)!;
    const [days, care, time] = await Promise.all([absenceLength(d, s.org, user, r), r.type === 'care_leave' ? careLeave(d, s.org, user, r.date_from) : null, r.type === 'time_comp' ? timeOffAccount(d, s.org, user, today) : null]);
    const years = yearsOf(r).map((y) => accounts.get(y)!.get(r.user_id)!);
    const away = around.filter((a) => a.date_from <= r.date_to && a.date_to >= r.date_from && a.status !== 'rejected' && a.user_id !== r.user_id && userIds.includes(a.user_id));
    // drafts too: whoever is away needs no shift, published or not
    const shifts = r.half_day ? [] : await listShifts(d, s.org.id, r.date_from, r.date_to, r.user_id);
    return { r, days, care, time, years, shifts, there: r.half_day ? null : thinnestDay(r), away: away.map((a) => ({ id: a.id, text: `${users.find((u) => u.id === a.user_id)!.name} (${fmtRange(a.date_from, a.date_to)}${a.status === 'requested' ? ', beantragt' : ''})` })) };
  });
  const projects = await listProjects(db, s.org.id, false);
  const corrections = await Promise.all((await listCorrections(db, s.org.id, userIds, { status: 'open' })).reverse().map(async (c) => ({ c, text: [correctionText(c, projects), correctionNote(c)].filter(Boolean).join(' · '), mayApply: await canApply(db, s, c) })));
  // previous month: who has not submitted yet
  const [py, pm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const prev = await evaluateOrgMonth(db, s, py, pm);
  const waitingRequests = await openRequests(db, s.org.id, py, pm);
  const notSubmitted = prev.employees.filter((e) => !isLockedStatus(e.period?.status) && monthDue(e));
  const toRemind = notSubmitted.map((e) => e.user).filter((u) => u.active && u.email && u.id !== s.user.id).map((u) => ({ id: u.id, name: u.name }));
  const clean = await withoutWaiting(db, s.org.id, submitted.filter((x) => !x.reasons.length && x.p.user_id !== s.user.id && !corrections.some(({ c }) => c.user_id === x.p.user_id && touches(c, x.e.summary.from, x.e.summary.to)) && !requests.some((r) => r.user_id === x.p.user_id && r.date_from <= x.e.summary.to && r.date_to >= x.e.summary.from)));
  // nobody handed these in, e.g. people without a login: approved together, they still can be countersigned later
  const cleanOpen = await withoutWaiting(db, s.org.id, notSubmitted.filter((e) => e.user.id !== s.user.id && !openReasons(e, missingOf(e, [])).length && !waitingRequests.some((r) => r.user_id === e.user.id) && !corrections.some(({ c }) => c.user_id === e.user.id && touches(c, e.summary.from, e.summary.to))).map((e) => ({ e, p: { user_id: e.user.id, year: py, month: pm } })));
  const olderOpen = await olderOpenMonths(db, s, users, py, pm);
  const recent = await db.query<PeriodRow & { name: string; unconfirmed: boolean }>(`select ${periodCols('p')}, u.name, ${unconfirmed('p')} as unconfirmed from zt_periods p join zt_users u on u.id = p.user_id where p.org_id = $1 and p.status in ('approved','exported') and p.user_id = any($2::uuid[]) order by p.approved_at desc nulls last limit 12`, [s.org.id, userIds]);
  const isAdmin = hasRole(s.user, 'admin');
  const [deputies, gaps, leaders] = await Promise.all([listDeputies(db, s), listGaps(db, s), listLeaders(db, s.org.id)]);
  const older = isAdmin ? await listBackfillDifferences(db, s.org.id) : [];

  return (
    <div>
      <PageHeader title="Freigaben" subtitle="Monatsabschlüsse, Abwesenheiten und Korrekturen" />
      <StandsIn s={s} />
      <ChristmasOpen s={s} months={[...submitted.map(({ p }) => p.month), ...(notSubmitted.length ? [pm] : [])]} />
      <Card title={`Eingereichte Monate (${submitted.length})`} className="mb-4" action={clean.length > 1 ? <ApproveClean {...bulk(clean)} /> : undefined}>
        {submitted.length === 0 ? (
          <p className="text-sm text-muted">Nichts zu prüfen.</p>
        ) : (
          <ul className="divide-y divide-line">
            {submitted.map(({ p, e, reasons }) => {
              const sum = e.summary;
              return (
                <li key={p.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-sm">
                    <div className="font-semibold">
                      {e.user.name} · {fmtMonth(p.year, p.month)}
                    </div>
                    <div className="text-muted">
                      Ist {fmtH(sum.workedMinutes)}
                      {!onlyHours(e.employment, sum) && ` · Soll ${fmtH(sum.targetMinutes)} · ÜSt ${fmtH(sum.overtimeMinutes)} · Saldo ${fmtH(sum.balanceEndMinutes, true)}`}
                    </div>
                    {!!sum.holidayPaidMinutes && <div>Arbeit am Feiertag: {fmtH(sum.holidayPaidMinutes)} ausbezahlt</div>}
                    {settlementShort(sum) && (
                      <div className="flex flex-wrap items-center gap-x-2" data-testid="overtime-line">
                        <span>
                          Überstunden: {settlementShort(sum)}
                          {sum.settlement!.decided && <span className="text-muted"> (für diesen Monat entschieden)</span>}
                        </span>
                        {(isAdmin || p.user_id !== s.user.id) && <OvertimeDecision userId={p.user_id} year={p.year} month={p.month} name={e.user.name} settlement={sum.settlement!} hours={{ ot50: sum.overtime50Minutes, ot100: sum.overtime100Minutes, extra: sum.mehrarbeitMinutes }} ownChoice={ownChoice(sum)} />}
                      </div>
                    )}
                    <div className="flex flex-wrap gap-1 my-1">
                      {reasons.length ? reasons.map((r) => <Badge key={r} tone={/Verst/.test(r) ? 'red' : 'amber'}>{r}</Badge>) : <Badge tone="green">ohne Auffälligkeiten</Badge>}
                    </div>
                    {p.employee_note && <div className="text-xs mt-1 bg-amber-50 rounded px-2 py-1">Anmerkung: {p.employee_note}</div>}
                    <div className="text-xs text-muted">eingereicht {submittedLabel(e)}</div>
                    {e.changedAfterSubmission && <div className="text-xs text-amber-800">Buchungen oder Abwesenheiten seit der Bestätigung geändert – das steht auch im PDF.</div>}
                    {e.recalculatedAfterSubmission && <div className="text-xs text-amber-800">Soll, Gutschriften oder Zeitkonto seit der Bestätigung geändert (Vertrag, Dienstplan, Einstellungen oder eine Entscheidung über Überstunden) – das steht auch im PDF.</div>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Link className="btn-ghost btn-sm" href={`/admin/mitarbeiter/${p.user_id}?m=${p.year}-${String(p.month).padStart(2, '0')}`}>
                      Prüfen
                    </Link>
                    <a className="btn-ghost btn-sm" href={`/api/export/journal?year=${p.year}&month=${p.month}&userId=${p.user_id}&inline=1`} target="_blank" rel="noreferrer">
                      PDF
                    </a>
                    {isAdmin || p.user_id !== s.user.id ? <PeriodActions userId={p.user_id} year={p.year} month={p.month} canReopen={isAdmin} status={p.status} problems={problemsOf(sum)} /> : <span className="text-muted text-sm">Den eigenen Monat gibt jemand anderer frei.</span>}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card title={`Abwesenheitsanträge (${requests.length})`} className="mb-4">
        {requests.length === 0 ? (
          <p className="text-sm text-muted">Keine offenen Anträge.</p>
        ) : (
          <ul className="divide-y divide-line">
            {waitingFor.map(({ r, days, care, time, years, shifts, there, away }) => (
              <li key={r.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm">
                <div className="min-w-0 flex-1 basis-60">
                  <div className="font-semibold">
                    {r.name} · {ABSENCE_LABELS[r.type]}
                    {partOfDay(r, undefined, '½ Tag')}
                  </div>
                  <div className="text-muted">
                    {r.date_from === r.date_to ? fmtDate(r.date_from, { weekday: true }) : `${fmtDate(r.date_from, { weekday: true })} – ${fmtDate(r.date_to, { weekday: true })}`}
                    {!r.minutes && days > 0 ? ` · ${fmtDays(days)}` : days === 0 && (r.date_from === r.date_to ? ' · der Tag ist ohnehin frei' : ' · die Tage sind ohnehin frei')}
                    {r.note && ` · ${r.note}`}
                  </div>
                  {years.map((vacation) => (
                    <div key={vacation.year} className={vacation.left < 0 && !vacation.unknown ? 'text-amber-800' : 'text-muted'}>
                      Urlaub {vacation.year}: {vacation.unknown ? 'Resturlaub noch nicht eingetragen' : `${vacation.left < 0 ? `${fmtDays(-vacation.left)} zu viel` : `es bleiben ${fmtDays(vacation.left)}`}, wenn alle Anträge genehmigt werden${vacation.after ? `. Gerechnet ist der Anteil bis zum letzten Arbeitstag` : ''}`}
                    </div>
                  ))}
                  {time && <div className={time.left < 0 ? 'text-amber-800' : 'text-muted'}>{timeOffParts(time)}</div>}
                  {care && <div className={care.days > care.week ? 'text-amber-800' : 'text-muted'}>{careLeaveText(care)}</div>}
                  {there && (
                    <div className={there.left < there.all / 2 ? 'text-amber-800' : 'text-muted'} data-testid="request-team">
                      {there.name}: {r.date_from === r.date_to ? '' : `am ${fmtDate(there.date, { weekday: true, year: false })} `}{there.left === 1 ? 'bleibt' : 'bleiben'} {there.left || 'niemand'} von {there.all}
                    </div>
                  )}
                  {shifts.length > 0 && (
                    <div className="text-amber-800" data-testid="request-shifts">
                      {shifts.length === 1 ? 'Eine Schicht ist' : `${shifts.length} Schichten sind`} schon geplant.{' '}
                      <Link className="underline" href={`/admin/dienstplan?w=${weekStart(shifts[0].date)}`}>
                        Im Dienstplan ansehen
                      </Link>
                    </div>
                  )}
                  <div className={away.length ? 'text-amber-800' : 'text-muted'}>{away.length ? `Gleichzeitig weg: ${away.map((a) => a.text).join(', ')}` : isAdmin ? 'Sonst ist in dieser Zeit niemand weg.' : 'Aus deinem Team ist sonst niemand weg.'}</div>
                </div>
                {isAdmin || r.user_id !== s.user.id ? <AbsenceDecision id={r.id} text={`${r.name} · ${ABSENCE_LABELS[r.type]} · ${fmtRange(r.date_from, r.date_to)}`} /> : <span className="text-muted">Darüber entscheidet jemand anderer.</span>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {corrections.length > 0 && (
        <Card title={`Korrekturanträge (${corrections.length})`} className="mb-4">
          <ul className="divide-y divide-line">
            {corrections.map(({ c, text, mayApply }) => (
              <li key={c.id} className="py-3 flex flex-wrap items-center justify-between gap-3 text-sm" data-testid="correction">
                <div className="min-w-0">
                  <div className="font-semibold">
                    <Link className="hover:underline" href={`/admin/mitarbeiter/${c.user_id}?m=${c.date_from.slice(0, 7)}#${c.date_from}`}>
                      {c.user_name}
                    </Link>
                  </div>
                  <div className="break-words">{text}</div>
                  <div className="text-muted break-words">
                    {c.reason} · beantragt am {fmtDate(toISODate(c.created_at, tz))}
                    {c.requested_by !== c.user_id && ` von ${c.requester_name ?? 'unbekannt'}`}
                  </div>
                  {!mayApply && <div className="text-xs text-muted">{c.user_id === s.user.id || c.requested_by === s.user.id ? 'Darüber entscheidet jemand anderer.' : 'Der Monat ist schon freigegeben. Übernehmen kann das ein Admin.'}</div>}
                </div>
                {(isAdmin || (c.user_id !== s.user.id && c.requested_by !== s.user.id)) && <CorrectionDecision id={c.id} text={`${c.user_name} · ${text}`} canApply={mayApply} />}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={`Noch nicht eingereicht: ${fmtMonth(py, pm)} (${notSubmitted.length})`} className="mb-4" action={cleanOpen.length > 1 ? <ApproveClean which="open" {...bulk(cleanOpen)} /> : undefined}>
        {notSubmitted.length === 0 ? (
          <p className="text-sm text-emerald-700">Alle Monate liegen vor.</p>
        ) : (
          <>
          {toRemind.length > 1 && <RemindAll people={toRemind} year={py} month={pm} />}
          <ul className="divide-y divide-line text-sm">
            {notSubmitted.map((e) => {
              const missing = missingOf(e, waitingRequests).length;
              const free = workedUnplanned(e);
              return (
              <li key={e.user.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <div className="min-w-0 flex-1 basis-60">
                  <span className="font-medium">{e.user.name}</span>
                  {e.period?.status === 'reopened' && <Badge tone="amber" className="ml-1">wieder geöffnet</Badge>}
                  <span className="text-muted">
                    {' '}
                    · Ist {fmtH(e.summary.workedMinutes)} · {e.summary.errorCount ? `${e.summary.errorCount} ${e.summary.errorCount === 1 ? 'Verstoß' : 'Verstöße'}` : 'keine Verstöße'}
                    {e.summary.warnCount > 0 && ` · ${e.summary.warnCount} ${e.summary.warnCount === 1 ? 'Hinweis' : 'Hinweise'}`}
                    {missing > 0 && ` · ${missing} ${missing === 1 ? 'Tag' : 'Tage'} ohne Zeiten`}
                    {free.length > 0 && ` · ${unplannedText(free)}`}
                  </span>
                  {beyondUsual(e.summary, e.employment) && (
                    <div className="flex flex-wrap items-center gap-x-2" data-testid="open-overtime">
                      <span>
                        {beyondUsual(e.summary, e.employment)}
                        {e.summary.settlement?.decided && <span className="text-muted"> (für diesen Monat entschieden)</span>}
                      </span>
                      {settlementShort(e.summary) && (isAdmin || e.user.id !== s.user.id) && <OvertimeDecision userId={e.user.id} year={py} month={pm} name={e.user.name} settlement={e.summary.settlement!} hours={{ ot50: e.summary.overtime50Minutes, ot100: e.summary.overtime100Minutes, extra: e.summary.mehrarbeitMinutes }} ownChoice={ownChoice(e.summary)} />}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Link className="btn-ghost btn-sm" href={`/admin/mitarbeiter/${e.user.id}?m=${py}-${String(pm).padStart(2, '0')}`}>
                    Prüfen
                  </Link>
                  {e.user.active && e.user.email && e.user.id !== s.user.id && <RemindButton userId={e.user.id} year={py} month={pm} />}
                  <PeriodActions userId={e.user.id} year={py} month={pm} canReopen={false} status="open" problems={problemsOf(e.summary)} />
                </div>
              </li>
              );
            })}
          </ul>
          </>
        )}
        {olderOpen.length > 0 && (
          <div className="mt-3 pt-3 border-t border-line text-sm" data-testid="older-open">
            <p className="font-medium mb-1">Auch davor offen</p>
            <ul className="space-y-1">
              {olderOpen.map(({ user, months }) => (
                <li key={user.id}>
                  {user.name}:{' '}
                  {months.map(([y, m], i) => (
                    <span key={`${y}-${m}`}>
                      {i > 0 && ', '}
                      <Link className="underline" href={`/admin/mitarbeiter/${user.id}?m=${y}-${String(m).padStart(2, '0')}`}>
                        {fmtMonth(y, m)}
                      </Link>
                    </span>
                  ))}
                </li>
              ))}
            </ul>
          </div>
        )}
      </Card>

      {(leaders.length > 1 || deputies.length > 0) && <Deputies me={s.user.id} admin={isAdmin} today={today} deputies={deputies} gaps={gaps} leaders={leaders} />}

      <Card title="Zuletzt freigegeben">
        {recent.rows.length === 0 ? (
          <EmptyState title="Noch keine Freigaben" />
        ) : (
          <ul className="divide-y divide-line text-sm">
            {recent.rows.map((p) => (
              <li key={p.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <span>
                  {p.name} · {fmtMonth(p.year, p.month)} <span className="text-muted">· Saldo {fmtH(p.balance_end, true)}</span>
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  {countersignedAt(p) ? <span className="text-xs text-muted">gegengezeichnet {fmtDate(toISODate(countersignedAt(p)!, tz))}</span> : p.unconfirmed && users.some((u) => u.id === p.user_id && canCountersign(u)) && <Badge tone="gray">Gegenzeichnung offen</Badge>}
                  <Badge tone="green">{p.status === 'exported' ? 'Exportiert' : 'Freigegeben'}</Badge>
                  {hasRole(s.user, 'admin') && <PeriodActions userId={p.user_id} year={p.year} month={p.month} canReopen status={p.status} />}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {older.length > 0 && (
        <Card title={`Ältere Freigaben mit Abweichungen (${older.length})`} className="mt-4">
          <p className="text-sm text-muted mb-2">Diese Monate wurden freigegeben, bevor Fairhours den ganzen Monat mitgespeichert hat. Es gelten die Werte von der Freigabe. Neu berechnet kämen andere heraus, z. B. wegen einer späteren Vertragsänderung. Passen die Werte, musst du nichts tun. Achtung: Der Vertrag von damals ist nicht gespeichert – öffnest du so einen Monat, wird er neu berechnet. Was sich ändert, siehst du vorher.</p>
          <ul className="divide-y divide-line text-sm" data-testid="older-approvals">
            {older.map((o) => (
              <li key={o.id} className="py-2">
                <Link className="font-medium hover:underline" href={`/admin/mitarbeiter/${o.user_id}?m=${o.year}-${String(o.month).padStart(2, '0')}`}>
                  {o.name} · {fmtMonth(o.year, o.month)}
                </Link>
                <div className="text-muted tabular-nums">{o.differences.map(fmtDifference).join(' · ')}</div>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

/** Months approved together, with what that pays out. */
function bulk(list: Array<{ p: { user_id: string; year: number; month: number }; e: EvaluatedPeriod }>) {
  const paid = list.reduce((sum, { e }) => sum + paidMinutes(e.summary, e.employment), 0);
  return {
    items: list.map(({ p, e }) => ({ userId: p.user_id, year: p.year, month: p.month, name: e.user.name, hours: fmtH(e.summary.workedMinutes), more: beyondUsual(e.summary, e.employment) })),
    paid: paid ? fmtH(paid) : null,
  };
}

function fmtDifference(d: SnapshotDifference): string {
  const f = (n: number) => (d.unit === 'days' ? `${n} T` : fmtH(n, d.field.startsWith('balance')));
  return `${d.label}: ${f(d.stored)} (heute ${f(d.recalculated)})`;
}
