import { paidOut } from '@/domain/settlement';
import { normalMinutes, payable } from '@/lib/export/wages';
import { countersignedAt } from '@/lib/countersign';
import { contractOn } from '@/domain/contract';
import { toISODate } from '@/domain/time';
import { getDb } from '@/db/client';
import { fail, handler, json } from '@/lib/api';
import { together } from '@/lib/batch';
import { leavingIn, leavingNotes } from '@/lib/leaving';
import { requireApiKey, type ApiScope } from '@/lib/apikeys';
import { getOrgById, orgRules, userEmployment } from '@/lib/org';
import { listAbsences, listEntries, listUsers, presentBetween } from '@/lib/repo';
import { listPublishedShifts, listShifts, getProfile, listFiles } from '@/lib/repo-v2';
import { evaluateUserMonth } from '@/lib/period';
import { hoursDecimal } from '@/lib/export/common';
import { monthRange } from '@/domain/time';
import { placeKind, siteName } from '@/domain/places';

export const dynamic = 'force-dynamic';

/**
 * Fairhours Public API v1 (read-only) for payroll/accounting systems.
 *   GET /api/v1/employees                         scope read:employees
 *   GET /api/v1/employees/{id}/profile            scope read:profiles   (onboarding master data)
 *   GET /api/v1/time-entries?from&to[&userId]     scope read:time
 *   GET /api/v1/absences?from&to                  scope read:time
 *   GET /api/v1/shifts?from&to                    scope read:shifts
 *   GET /api/v1/payroll/{year}/{month}            scope read:payroll    (buckets per employee, decimal hours)
 * Auth: Authorization: Bearer zt_live_…  ·  Pagination: none (monthly volumes are small); dates ISO, times UTC.
 */
export const GET = handler(async (req, { params }) => {
  const path = Array.isArray(params.path) ? (params.path as string[]) : [params.path];
  const url = new URL(req.url);
  const db = await getDb();
  const q = (k: string) => url.searchParams.get(k);
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;

  if (path[0] === 'employees' && path.length === 1) {
    const p = await requireApiKey(db, req, 'read:employees');
    const org = await getOrgById(db, p.orgId);
    const rules = orgRules(org!);
    const users = (await listUsers(db, p.orgId, { includeInactive: q('includeInactive') === '1' })).filter((u) => u.role !== 'payroll');
    return json({
      data: users.map((u) => {
        const e = contractOn(userEmployment(u, rules), toISODate(new Date(), rules.timeZone));
        return { id: u.id, personnelNo: u.personnel_no, name: u.name, email: u.email, role: u.role, active: u.active, weeklyHours: hoursDecimal(e.weeklyMinutes), workDays: e.workDays, recordsTime: e.recordsTime !== false, trackingStart: e.trackingStart ?? null, recordMode: e.recordMode, gleitzeit: e.gleitzeit, allIn: e.allIn, startDate: e.startDate ?? null, endDate: e.endDate ?? null, vacationDaysPerYear: e.vacationDaysPerYear };
      }),
    });
  }
  if (path[0] === 'employees' && path[2] === 'profile') {
    const p = await requireApiKey(db, req, 'read:profiles');
    const prof = await getProfile(db, p.orgId, path[1]);
    if (!prof) return fail(404, 'Kein Profil.');
    const files = await listFiles(db, p.orgId, path[1]);
    return json({ data: { userId: prof.user_id, submittedAt: prof.submitted_at, reviewedAt: prof.reviewed_at, completeness: prof.completeness, validation: prof.validation, profile: prof.data, documents: files.map((f) => ({ id: f.id, kind: f.kind, filename: f.filename, mime: f.mime, sizeBytes: f.size_bytes, sha256: f.sha256 })) } });
  }
  if (path[0] === 'time-entries' || path[0] === 'absences' || path[0] === 'shifts') {
    const scope: ApiScope = path[0] === 'shifts' ? 'read:shifts' : 'read:time';
    const p = await requireApiKey(db, req, scope);
    const from = q('from');
    const to = q('to');
    if (!from || !to || !dateRe.test(from) || !dateRe.test(to)) return fail(400, 'from und to (YYYY-MM-DD) erforderlich.');
    if (path[0] === 'shifts') {
      const who = q('userId') || undefined;
      const drafts = (await listShifts(db, p.orgId, from, to, who)).filter((r) => r.status === 'draft' && !r.published);
      const rows = [...(await listPublishedShifts(db, p.orgId, from, to, who)), ...drafts].sort((a, b) => (a.date + a.start_time < b.date + b.start_time ? -1 : 1));
      return json({ data: rows.map((r) => ({ id: r.id, userId: r.user_id, date: r.date, start: r.start_time, end: r.end_time, breakMinutes: r.break_minutes, location: placeKind(r.location), site: siteName(r.location), projectId: r.project_id, note: r.note, status: r.status, adoptedEntryId: r.adopted_entry_id })) });
    }
    const users = (await listUsers(db, p.orgId, { includeInactive: true })).filter((u) => !q('userId') || u.id === q('userId'));
    const rows = await together(db, users, async (d, u) => {
      const out: unknown[] = [];
      if (path[0] === 'time-entries') {
        for (const e of await listEntries(d, p.orgId, u.id, from, to)) out.push({ id: e.id, userId: u.id, personnelNo: u.personnel_no, date: e.date, startAt: e.start_at, endAt: e.end_at, breakMinutes: e.break_minutes, breaks: e.breaks, durationMinutes: e.duration_minutes, type: e.type, location: placeKind(e.location), site: siteName(e.location), projectId: e.project_id, note: e.note, source: e.source, status: e.status, updatedAt: e.updated_at });
      } else {
        for (const a of await listAbsences(d, p.orgId, u.id, from, to)) out.push({ id: a.id, userId: u.id, personnelNo: u.personnel_no, dateFrom: a.date_from, dateTo: a.date_to, type: a.type, halfDay: a.half_day, minutes: a.minutes ?? null, status: a.status, note: a.note });
      }
      return out;
    });
    return json({ data: rows.flat() });
  }
  if (path[0] === 'payroll' && path.length === 3) {
    const p = await requireApiKey(db, req, 'read:payroll');
    const year = Number(path[1]);
    const month = Number(path[2]);
    if (!year || !month || month < 1 || month > 12) return fail(400, 'Pfad: /payroll/{year}/{month}');
    const org = await getOrgById(db, p.orgId);
    const { from, to } = monthRange(year, month);
    const users = await presentBetween(db, p.orgId, await listUsers(db, p.orgId, { includeInactive: true }), from, to);
    const data = await together(db, users, async (d, u) => {
      const { summary, employment, period, user, submission } = await evaluateUserMonth(d, org!, u, year, month);
      const x = summary.settlement;
      return {
        userId: u.id,
        personnelNo: user.personnel_no,
        name: user.name,
        status: period?.status ?? 'open',
        submittedAt: period?.submitted_at ?? null,
        submittedBy: submission?.by ?? null,
        submittedByName: submission?.name ?? null,
        approvedAt: period?.approved_at ?? null,
        countersignedAt: countersignedAt(period),
        hours: { target: hoursDecimal(summary.targetMinutes), worked: hoursDecimal(summary.workedMinutes), travel: hoursDecimal(summary.travelMinutes), oncall: hoursDecimal(summary.oncallMinutes), credit: hoursDecimal(summary.creditMinutes), normal: hoursDecimal(normalMinutes(summary)), mehrarbeit: hoursDecimal(summary.mehrarbeitMinutes), mehrarbeitUpTo40: hoursDecimal(summary.differenceMinutes ?? 0), overtime: hoursDecimal(summary.overtimeMinutes), overtime50: hoursDecimal(summary.overtime50Minutes), overtime100: hoursDecimal(summary.overtime100Minutes), night: hoursDecimal(summary.nightMinutes), sunday: hoursDecimal(summary.sundayMinutes), holidayWork: hoursDecimal(summary.holidayMinutes), holidayPaid: hoursDecimal(summary.holidayPaidMinutes ?? 0), rosterBeyondContract: hoursDecimal(summary.rosterOverMinutes ?? 0), timeComp: hoursDecimal(summary.timeCompMinutes), balanceStart: hoursDecimal(summary.balanceStartMinutes), balanceCorrection: hoursDecimal(summary.balanceCorrectionMinutes ?? 0), balanceEnd: hoursDecimal(summary.balanceEndMinutes) },
        settlement: x ? { paid50: hoursDecimal(x.paid50), paid100: hoursDecimal(x.paid100), paidMehrarbeit: hoursDecimal(x.paidExtra), paidMehrarbeitUpTo40: hoursDecimal(payable(summary, employment).difference), kept: hoursDecimal(x.kept50 + x.kept100 + x.keptExtra), surchargeAsTime: hoursDecimal(x.bonus), surchargePaid50: hoursDecimal(x.bonusPaid ? x.kept50 : 0), surchargePaid100: hoursDecimal(x.bonusPaid ? x.kept100 : 0), covered: hoursDecimal(x.covered), creditPaid: hoursDecimal(paidOut(summary, 'payout')), creditPaid50: hoursDecimal(paidOut(summary, 'payout50')) } : null,
        days: { worked: summary.workedDays, holiday: summary.holidayDays, remoteOnly: summary.remoteOnlyDays, oncall: summary.oncallDays, ...summary.absenceDays },
        byProject: Object.fromEntries(Object.entries(summary.byProject).map(([k, v]) => [k, hoursDecimal(v)])),
        findings: summary.violations.filter((v) => v.severity !== 'info').map((v) => ({ code: v.code, severity: v.severity, date: v.date, message: v.message, legalRef: v.legalRef })),
      };
    });
    const leaving = (await leavingIn(db, org!, await listUsers(db, p.orgId, { includeInactive: true }), year, month, toISODate(new Date(), org!.time_zone))).map((l) => ({
      userId: l.userId,
      personnelNo: l.pn || null,
      name: l.name,
      endDate: l.endDate,
      vacationDays: l.unknown ? null : l.vacation.days,
      vacationDaysOver: l.unknown ? null : l.vacation.over,
      balance: l.balanceMinutes === null ? null : hoursDecimal(l.balanceMinutes),
      approved: l.approved,
      notes: leavingNotes(l),
    }));
    return json({ data, leaving, meta: { year, month, unit: 'decimal hours / days', generatedAt: new Date().toISOString() } });
  }
  return fail(404, 'Unbekannter Endpunkt. Siehe /api/v1 Dokumentation (ops/API.md).');
});
