import ExcelJS from 'exceljs';
import { listPayTerms } from '@/lib/all-in';
import { listContractDates } from '@/lib/contract-dates';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { listDepartments } from '@/lib/departments';
import { handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { fileSafe } from '@/lib/export/common';
import { personTables } from '@/lib/export/tables';
import { exportDownload } from '@/lib/full-export';
import { correctionText, listCorrections } from '@/lib/correction-store';
import { listProjects, withKnownBreaks, type EntryRow } from '@/lib/repo';
import { getProfile, listFiles } from '@/lib/repo-v2';
import { listAvailability } from '@/lib/availability';
import { listDuties } from '@/lib/oncall';
import { listExpenses } from '@/lib/expenses';
import { listJourneys } from '@/lib/journeys';
import { listTrips } from '@/lib/trips';
import { documentsFor } from '@/lib/documents';
import { env } from '@/lib/env';
import { listVacationBookings } from '@/lib/vacation';
import type { Employment } from '@/domain/types';

export const dynamic = 'force-dynamic';

/** Art. 15 DSGVO / § 26 Abs 8 AZG – the employee's own data. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const wanted = new URL(req.url).searchParams.get('format');
  const format = wanted === 'json' || wanted === 'zip' ? wanted : 'xlsx';
  const db = await getDb();
  const actor = { id: s.user.id, email: s.user.email, ip: clientIp() };
  if (format === 'zip') {
    await audit(db, actor, s.org.id, 'me.export', 'user', s.user.id, null, { format });
    return exportDownload(db, { org: s.org, person: s.user });
  }
  const [booked, absences, periods, logins, auditRows, vacation, corrections, availability, offers, handovers, swaps, notices, deputies, documents, questionnaire, uploads, qualifications, youth, claims, payTerms, contractDates] = await Promise.all([
    db.query<Pick<EntryRow, 'breaks' | 'break_minutes' | 'start_at' | 'end_at'>>(`select date, start_at, end_at, break_minutes, breaks, duration_minutes, type, location, project_id, note, source, status, created_at, updated_at from zt_time_entries where org_id = $2 and user_id = $1 and deleted_at is null order by date, start_at`, [s.user.id, s.org.id]),
    db.query(`select date_from, date_to, type, half_day, minutes, note, covered, status, created_at, decided_at, decision_note from zt_absences where org_id = $2 and user_id = $1 and deleted_at is null order by date_from`, [s.user.id, s.org.id]),
    db.query(`select year, month, status, submitted_at, approved_at, case when countersigned_approval = approved_at then countersigned_at end as countersigned_at, balance_start, balance_end, employee_note from zt_periods where org_id = $2 and user_id = $1 order by year, month`, [s.user.id, s.org.id]),
    db.query(`select created_at, last_seen_at, ip, user_agent from zt_sessions where user_id = $1 order by created_at desc limit 100`, [s.user.id]),
    db.query(`select action, entity, entity_id, at, actor_email from zt_audit_log where org_id = $1 and (actor_id = $2 or (entity in ('time_entry','absence','period','user','vacation','time_account','correction','availability') and (after->>'user_id' = $2::text or before->>'user_id' = $2::text or entity_id = $2::text)) or (action like 'deputy.%' and $2::text in (after->>'deputy_id', before->>'deputy_id'))) order by at desc limit 2000`, [s.org.id, s.user.id]),
    listVacationBookings(db, s.org.id, [s.user.id]),
    listCorrections(db, s.org.id, [s.user.id]),
    listAvailability(db, s.org.id, [s.user.id], '1900-01-01', '9999-12-31'),
    db.query<{ created_at: string; status: string; answered_at: string | null; date: string; start: string; end: string }>(`select created_at, status, answered_at, offered->>'date' as date, offered->>'start' as start, offered->>'end' as "end" from zt_shift_offers where org_id = $2 and user_id = $1 order by created_at`, [s.user.id, s.org.id]),
    db.query(`select created_at, status, answered_at, offered->>'date' as date, offered->>'start' as start, offered->>'end' as "end" from zt_shift_handovers where org_id = $2 and user_id = $1 order by created_at`, [s.user.id, s.org.id]),
    // from both sides, without the name of the other
    db.query(`select created_at, status, answered_at, user_id = $1 as asked, case when user_id = $1 then give - 'userId' else take - 'userId' end as own, case when user_id = $1 then take else give end - '{userId,note,projectId}'::text[] as other from zt_shift_swaps where org_id = $2 and $1 in (user_id, other_id) order by created_at`, [s.user.id, s.org.id]),
    db.query<{ created_at: string; title: string; body: string; read_at: string | null }>(`select n.created_at, n.title, n.body, r.read_at from zt_notice_recipients r join zt_notices n on n.id = r.notice_id where n.org_id = $1 and r.user_id = $2 order by n.created_at`, [s.org.id, s.user.id]),
    db.query(`select case when d.user_id = $2 then 'represented_by' else 'represents' end as kind, u.name, d.date_from, d.date_to from zt_deputies d join zt_users u on u.id = case when d.user_id = $2 then d.deputy_id else d.user_id end where d.org_id = $1 and $2::uuid in (d.user_id, d.deputy_id) order by d.date_from`, [s.org.id, s.user.id]),
    documentsFor(db, s.org.id, s.user.id),
    getProfile(db, s.org.id, s.user.id),
    listFiles(db, s.org.id, s.user.id),
    db.query(`select q.name, h.valid_until from zt_user_qualifications h join zt_qualifications q on q.id = h.qualification_id where h.org_id = $1 and h.user_id = $2 order by lower(q.name)`, [s.org.id, s.user.id]),
    db.query(`select residence, job, guardians, guardians_residence, updated_at from zt_youth_records where org_id = $1 and user_id = $2`, [s.org.id, s.user.id]),
    db.query(`select date_from, date_to, status, created_at from zt_sick_claims where org_id = $1 and user_id = $2 order by date_from`, [s.org.id, s.user.id]),
    listPayTerms(db, s.org.id, [s.user.id]),
    listContractDates(db, s.org.id, [s.user.id]),
  ]);
  const entries = { rows: booked.rows.map(withKnownBreaks) };
  await audit(db, actor, s.org.id, 'me.export', 'user', s.user.id, null, { format });
  const departments = await listDepartments(db, s.org.id);
  const departmentName = (id: string | null) => departments.find((d) => d.id === id)?.name ?? null;
  // what an hour costs the company and how it bills is its own calculation
  const own = <T extends Partial<Employment>>({ hourlyCost: _, helper: _h, ...e }: T) => e;
  const employment = own({ ...s.user.employment, ...(s.user.employment?.stays && { stays: s.user.employment.stays.map(own) }) } as Partial<Employment>);
  const profile = { id: s.user.id, name: s.user.name, email: s.user.email, role: s.user.role, personnel_no: s.user.personnel_no, phone: s.user.phone ?? null, language: s.user.lang ?? null, department: departmentName(s.user.department_id), former_departments: (s.user.department_history ?? []).map((h) => ({ name: departmentName(h.id) ?? 'gelöscht', until: h.until })), employment, created_at: s.user.created_at, last_login_at: s.user.last_login_at, consent_at: s.user.consent_at, organisation: { name: s.org.name, legal_name: s.org.legal_name, address: s.org.address } };
  if (format === 'json') {
    const body = JSON.stringify({ exported_at: new Date().toISOString(), profile, time_entries: entries.rows, absences: absences.rows, notices: notices.rows, deputies: deputies.rows, qualifications: qualifications.rows, youth_register: youth.rows[0] ?? null, sick_leave_subsidies: claims.rows, all_in_salary: payTerms.map(({ userId: _u, ...t }) => t), contract_dates: contractDates.map(({ kind, label, due, remindOn, done }) => ({ kind, label, due, remind_on: remindOn, done })), shift_handovers: handovers.rows, shift_swaps: swaps.rows, documents: documents.map((d) => ({ title: d.title, created_at: d.createdAt, opened_at: d.openedAt, url: `${env.appUrl}/api/documents/${d.id}` })), questionnaire: questionnaire && { data: questionnaire.data, consents: questionnaire.consents, submitted_at: questionnaire.submitted_at }, uploads: uploads.map((f) => ({ kind: f.kind, filename: f.filename, created_at: f.created_at, url: `${env.appUrl}/api/files/${f.id}` })), vacation_account: vacation.map(({ user_id: _u, ...v }) => v), periods: periods.rows, correction_requests: corrections.map((c) => ({ created_at: c.created_at, requested_by: c.requester_name, what: correctionText(c), before: c.before, change: c.change, reason: c.reason, status: c.status, decided_at: c.decided_at, decision_note: c.decision_note })), availability: availability[s.user.id] ?? [], oncall_plan: (await listDuties(db, s.org.id, [s.user.id], '1900-01-01', '9999-12-31')).map(({ userId: _u, ...d }) => d), trips: (await listTrips(db, s.org.id, '1900-01-01', '9999-12-31', [s.user.id])).map(({ userId: _u, version: _v, ...x }) => x), journeys: (await listJourneys(db, s.org.id, '1900-01-01', '9999-12-31', [s.user.id])).map(({ userId: _u, version: _v, ...x }) => x), expenses: (await listExpenses(db, s.org.id, '1900-01-01', '9999-12-31', [s.user.id])).map(({ userId: _u, sha256: _h, version: _v, ...x }) => ({ ...x, receipt: x.receipt && `${env.appUrl}/api/expenses/${x.id}` })), shift_offers: offers.rows, sessions: logins.rows, audit: auditRows.rows }, null, 2);
    return new Response(body, { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="Datenauskunft_${fileSafe(s.user.name)}.json"` } });
  }
  const wb = new ExcelJS.Workbook();
  for (const table of personTables(db, s.org, await listProjects(db, s.org.id))) {
    const sheet = wb.addWorksheet(table.name);
    sheet.columns = table.head.map((header) => ({ header, width: 20 }));
    for (const r of await table.rows([s.user.id])) sheet.addRow(r.cells);
  }
  const wf = wb.addWorksheet('Dokumente');
  wf.columns = ['Dokument', 'Bereitgestellt', 'Geöffnet', 'Datei'].map((h) => ({ header: h, width: 28 }));
  for (const d of documents) wf.addRow([d.title, d.createdAt, d.openedAt ?? '', `${env.appUrl}/api/documents/${d.id}`]);
  const w4 = wb.addWorksheet('Profil');
  for (const [k, v] of Object.entries(profile)) w4.addRow([k, typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')]);
  const buf = await wb.xlsx.writeBuffer();
  return new Response(Buffer.from(buf as ArrayBuffer), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="Meine_Zeiten_${fileSafe(s.user.name)}.xlsx"` } });
});
