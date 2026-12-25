import ExcelJS from 'exceljs';
import { getDb } from '@/db/client';
import { apiSession, clientIp } from '@/lib/auth';
import { listDepartments } from '@/lib/departments';
import { handler, unauthorized } from '@/lib/api';
import { audit } from '@/lib/audit';
import { breakKey, breakTimes } from '@/domain/breaks';
import type { Break } from '@/domain/types';
import { fileSafe } from '@/lib/export/common';
import { correctionText, listCorrections } from '@/lib/correction-store';
import { withKnownBreaks, type EntryRow } from '@/lib/repo';
import { listAvailability } from '@/lib/availability';
import { documentsFor } from '@/lib/documents';
import { env } from '@/lib/env';
import { listVacationBookings } from '@/lib/vacation';
import { availabilityText, fmtDate, placeLabel, TYPE_LABELS, ABSENCE_LABELS, CORRECTION_LABELS } from '@/lib/format';

export const dynamic = 'force-dynamic';

/** Art. 15 DSGVO / § 26 Abs 8 AZG – the employee's own data. */
export const GET = handler(async (req) => {
  const s = await apiSession();
  if (!s) return unauthorized();
  const format = new URL(req.url).searchParams.get('format') === 'json' ? 'json' : 'xlsx';
  const db = await getDb();
  const [booked, absences, periods, logins, auditRows, vacation, corrections, availability, offers, notices, documents] = await Promise.all([
    db.query<Pick<EntryRow, 'breaks' | 'break_minutes' | 'start_at' | 'end_at'>>(`select date, start_at, end_at, break_minutes, breaks, duration_minutes, type, location, project_id, note, source, status, created_at, updated_at from zt_time_entries where org_id = $2 and user_id = $1 and deleted_at is null order by date, start_at`, [s.user.id, s.org.id]),
    db.query(`select date_from, date_to, type, half_day, note, covered, status, created_at, decided_at from zt_absences where org_id = $2 and user_id = $1 and deleted_at is null order by date_from`, [s.user.id, s.org.id]),
    db.query(`select year, month, status, submitted_at, approved_at, case when countersigned_approval = approved_at then countersigned_at end as countersigned_at, balance_start, balance_end, employee_note from zt_periods where org_id = $2 and user_id = $1 order by year, month`, [s.user.id, s.org.id]),
    db.query(`select created_at, last_seen_at, ip, user_agent from zt_sessions where user_id = $1 order by created_at desc limit 100`, [s.user.id]),
    db.query(`select action, entity, entity_id, at, actor_email from zt_audit_log where org_id = $1 and (actor_id = $2 or (entity in ('time_entry','absence','period','user','vacation','correction','availability') and (after->>'user_id' = $2::text or before->>'user_id' = $2::text or entity_id = $2::text))) order by at desc limit 2000`, [s.org.id, s.user.id]),
    listVacationBookings(db, s.org.id, [s.user.id]),
    listCorrections(db, s.org.id, [s.user.id]),
    listAvailability(db, s.org.id, [s.user.id], '1900-01-01', '9999-12-31'),
    db.query<{ created_at: string; status: string; answered_at: string | null; date: string; start: string; end: string }>(`select created_at, status, answered_at, offered->>'date' as date, offered->>'start' as start, offered->>'end' as "end" from zt_shift_offers where org_id = $2 and user_id = $1 order by created_at`, [s.user.id, s.org.id]),
    db.query<{ created_at: string; title: string; body: string; read_at: string | null }>(`select n.created_at, n.title, n.body, r.read_at from zt_notice_recipients r join zt_notices n on n.id = r.notice_id where n.org_id = $1 and r.user_id = $2 order by n.created_at`, [s.org.id, s.user.id]),
    documentsFor(db, s.org.id, s.user.id),
  ]);
  const entries = { rows: booked.rows.map(withKnownBreaks) };
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'me.export', 'user', s.user.id, null, { format });
  const profile = { id: s.user.id, name: s.user.name, email: s.user.email, role: s.user.role, personnel_no: s.user.personnel_no, language: s.user.lang ?? null, department: (await listDepartments(db, s.org.id)).find((d) => d.id === s.user.department_id)?.name ?? null, employment: s.user.employment, created_at: s.user.created_at, last_login_at: s.user.last_login_at, consent_at: s.user.consent_at, organisation: { name: s.org.name, legal_name: s.org.legal_name, address: s.org.address } };
  if (format === 'json') {
    const body = JSON.stringify({ exported_at: new Date().toISOString(), profile, time_entries: entries.rows, absences: absences.rows, notices: notices.rows, documents: documents.map((d) => ({ title: d.title, created_at: d.createdAt, opened_at: d.openedAt, url: `${env.appUrl}/api/documents/${d.id}` })), vacation_account: vacation.map(({ user_id: _u, ...v }) => v), periods: periods.rows, correction_requests: corrections.map((c) => ({ created_at: c.created_at, requested_by: c.requester_name, what: correctionText(c), before: c.before, change: c.change, reason: c.reason, status: c.status, decided_at: c.decided_at, decision_note: c.decision_note })), availability: availability[s.user.id] ?? [], shift_offers: offers.rows, sessions: logins.rows, audit: auditRows.rows }, null, 2);
    return new Response(body, { headers: { 'content-type': 'application/json', 'content-disposition': `attachment; filename="Datenauskunft_${fileSafe(s.user.name)}.json"` } });
  }
  const wb = new ExcelJS.Workbook();
  const w1 = wb.addWorksheet('Buchungen');
  w1.columns = ['Datum', 'Beginn', 'Ende', 'Pause min', 'Pause von–bis', 'Dauer min', 'Art', 'Ort', 'Notiz', 'Quelle', 'Status'].map((h) => ({ header: h, width: 14 }));
  const tz = s.org.time_zone;
  const t = (v: unknown) => (v ? new Intl.DateTimeFormat('de-AT', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: tz }).format(new Date(String(v))) : '');
  for (const r of entries.rows as unknown as Record<string, unknown>[]) w1.addRow([fmtDate(String(r.date)), t(r.start_at), t(r.end_at), r.break_minutes, breakKey(breakTimes(r.breaks as Break[] | null, tz)), r.duration_minutes ?? '', TYPE_LABELS[String(r.type)], placeLabel(String(r.location)), r.note ?? '', r.source, r.status]);
  const w2 = wb.addWorksheet('Abwesenheiten');
  w2.columns = ['Von', 'Bis', 'Art', 'Halber Tag', 'Status', 'Notiz'].map((h) => ({ header: h, width: 16 }));
  for (const r of absences.rows as Record<string, unknown>[]) w2.addRow([fmtDate(String(r.date_from)), fmtDate(String(r.date_to)), ABSENCE_LABELS[String(r.type)], r.half_day ? 'ja' : '', r.status, r.note ?? '']);
  const wv = wb.addWorksheet('Urlaubskonto');
  wv.columns = ['Datum', 'Art', 'Tage', 'Grund'].map((h) => ({ header: h, width: 18 }));
  for (const v of vacation) wv.addRow([fmtDate(v.date), v.kind === 'start' ? 'Stand' : 'Korrektur', v.days, v.note ?? '']);
  const w3 = wb.addWorksheet('Monate');
  w3.columns = ['Jahr', 'Monat', 'Status', 'Eingereicht', 'Freigegeben', 'Gegengezeichnet', 'Saldo Start min', 'Saldo Ende min'].map((h) => ({ header: h, width: 16 }));
  for (const r of periods.rows as Record<string, unknown>[]) w3.addRow([r.year, r.month, r.status, r.submitted_at ?? '', r.approved_at ?? '', r.countersigned_at ?? '', r.balance_start, r.balance_end]);
  const wk = wb.addWorksheet('Korrekturanträge');
  wk.columns = ['Beantragt', 'Änderung', 'Grund', 'Status', 'Entschieden', 'Antwort'].map((h) => ({ header: h, width: 24 }));
  for (const c of corrections) wk.addRow([c.created_at, correctionText(c), c.reason, CORRECTION_LABELS[c.status], c.decided_at ?? '', c.decision_note ?? '']);
  const wd = wb.addWorksheet('Verfügbarkeit');
  wd.columns = ['Art', 'Wann'].map((h) => ({ header: h, width: 40 }));
  for (const a of availability[s.user.id] ?? []) wd.addRow([a.kind === 'no' ? 'kann nicht' : 'arbeitet gern', availabilityText(a)]);
  const wo = wb.addWorksheet('Anfragen einzuspringen');
  wo.columns = ['Gefragt am', 'Schicht', 'Antwort'].map((h) => ({ header: h, width: 28 }));
  for (const o of offers.rows) wo.addRow([o.created_at, `${fmtDate(o.date)} ${o.start}–${o.end}`, { open: 'offen', accepted: 'zugesagt', declined: 'abgesagt', withdrawn: 'beendet' }[o.status]]);
  const wn = wb.addWorksheet('Mitteilungen');
  wn.columns = ['Gesendet', 'Betreff', 'Text', 'Gelesen'].map((h) => ({ header: h, width: 28 }));
  for (const n of notices.rows) wn.addRow([n.created_at, n.title, n.body, n.read_at ?? '']);
  const wf = wb.addWorksheet('Dokumente');
  wf.columns = ['Dokument', 'Bereitgestellt', 'Geöffnet', 'Datei'].map((h) => ({ header: h, width: 28 }));
  for (const d of documents) wf.addRow([d.title, d.createdAt, d.openedAt ?? '', `${env.appUrl}/api/documents/${d.id}`]);
  const w4 = wb.addWorksheet('Profil');
  for (const [k, v] of Object.entries(profile)) w4.addRow([k, typeof v === 'object' ? JSON.stringify(v) : String(v ?? '')]);
  const buf = await wb.xlsx.writeBuffer();
  return new Response(Buffer.from(buf as ArrayBuffer), { headers: { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'content-disposition': `attachment; filename="Meine_Zeiten_${fileSafe(s.user.name)}.xlsx"` } });
});
