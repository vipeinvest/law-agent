import { z } from 'zod';
import { onlyHours } from '@/domain/rules';
import { getDb } from '@/db/client';
import { apiSession, clientIp, hasRole } from '@/lib/auth';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { needsApproval, payrollMonth } from '@/lib/export/common';
import { buildPayrollXlsx, buildProjectsXlsx } from '@/lib/export/payroll-xlsx';
import { approvalsIn, fileStem, payrollExtras, programFile } from '@/lib/export/payroll-files';
import { buildJournalPdf } from '@/lib/export/journal-pdf';
import { escapeHtml, layout, sendMail } from '@/lib/mail';
import { fmtDate, fmtDays, fmtMonth, fmtNumber } from '@/lib/format';
import { isFrozenStatus } from '@/lib/repo';
import { audit } from '@/lib/audit';
import { withoutTimes } from '@/lib/open-points';
import { openPayItems } from '@/lib/pay-items';
import { markExported, onceOnly } from '@/lib/payroll-report';
import { formatMinutes, toISODate } from '@/domain/time';

export const dynamic = 'force-dynamic';

export const POST = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  if (!hasRole(s.user, 'manager') && s.user.role !== 'payroll') return fail(403, 'Keine Berechtigung.');
  const b = await parseBody(req, z.object({ year: z.number().int(), month: z.number().int().min(1).max(12), to: z.string().email().optional(), includeJournals: z.boolean().default(true), includeProjects: z.boolean().default(false), markExported: z.boolean().default(true), remember: z.boolean().default(false), message: z.string().max(2000).optional() }));
  const to = b.to || s.org.payroll_email;
  if (!to) return fail(400, 'Keine Empfängeradresse (Lohnverrechnung) hinterlegt.');
  const db = await getDb();
  const data = await payrollMonth(db, s, b.year, b.month);
  const extras = await payrollExtras(db, s, data);
  const { corrected, leaving, late } = extras;
  const items = data.items ?? [];
  const notApproved = data.employees.filter((e) => needsApproval(e) && !isFrozenStatus(e.period?.status));
  const stem = fileStem(s.org, b.year, b.month);
  const attachments: Array<{ filename: string; content: Uint8Array }> = [{ filename: `Lohnverrechnung_${stem}.xlsx`, content: await buildPayrollXlsx(s.org, data, extras) }];
  const program = programFile(s.org, data);
  if (program) attachments.push({ filename: program.name, content: program.content });
  if (b.includeJournals) attachments.push({ filename: `Arbeitszeitnachweise_${stem}.pdf`, content: await buildJournalPdf(data.employees) });
  if (b.includeProjects) attachments.push({ filename: `Projekte_${stem}.xlsx`, content: await buildProjectsXlsx(s.org, data) });
  const label = fmtMonth(b.year, b.month);
  const summaryLines = data.employees.map((e) => `- ${e.user.name}${e.user.personnel_no ? ' (' + e.user.personnel_no + ')' : ''}: Ist ${formatMinutes(e.summary.workedMinutes)} h${onlyHours(e.employment, e.summary) ? ' (freier Vertrag)' : `, Soll ${formatMinutes(e.summary.targetMinutes)} h, ÜSt ${formatMinutes(e.summary.overtimeMinutes)} h`}, Urlaub ${e.summary.absenceDays.vacation} T, KS ${e.summary.absenceDays.sick} T${onlyHours(e.employment, e.summary) ? '' : `, Saldo ${formatMinutes(e.summary.balanceEndMinutes, { sign: true })} h`}${notApproved.includes(e) ? ' [nicht freigegeben]' : ''}${gapsText(e)}`);
  const once = onceOnly(corrected, b);
  const correctionLines = corrected.filter((m) => m.rows.length).map((m) => `- ${m.name}${m.pn ? ' (' + m.pn + ')' : ''}, ${fmtMonth(m.year, m.month)}: ${m.rows.map((r) => `${r.label} ${signed(r.difference)} ${r.unit === 'Stunden' ? 'h' : 'T'}`).join(', ')}`);
  const told = items.filter((i) => i.reported).length;
  const itemLines = [
    items.length ? `Zulagen und Prämien: ${items.length} für ${label}${told ? `, davon ${told} schon gemeldet` : ''}, in den Blättern „Zulagen und Prämien“ und „Lohnarten-Import“.` : '',
    late.length ? `Nachträge für frühere Monate: ${late.length}, nur im Blatt „Zulagen und Prämien“.` : '',
  ].filter(Boolean).join('\n');
  const leavingLines = leaving.map((l) => `- ${l.name}${l.pn ? ' (' + l.pn + ')' : ''}, letzter Arbeitstag ${fmtDate(l.endDate)}: offener Urlaub ${l.unknown ? 'nicht bekannt, Stand fehlt' : fmtDays(l.vacation.days)}${l.recordsTime ? `, Zeitkonto ${l.balanceMinutes === null ? 'noch offen' : `${formatMinutes(l.balanceMinutes, { sign: true })} h`}` : ''}${l.recordsTime && !l.approved ? ' [vorläufig]' : ''}${l.otherEnd.length ? ' [bitte Hinweise beachten]' : ''}`);
  const text = `Sehr geehrte Damen und Herren,\n\nanbei die Arbeitszeitdaten von ${s.org.legal_name || s.org.name} für ${label}.\n\n${b.message ? b.message + '\n\n' : ''}Übersicht:\n${summaryLines.join('\n')}\n${leavingLines.length ? `\nAustritte (Rechenweg und Hinweise im Blatt „Austritte“):\n${leavingLines.join('\n')}\n` : ''}${itemLines ? `\n${itemLines}\n` : ''}${correctionLines.length ? `\nKorrekturen zu schon gemeldeten Monaten (Differenz zur letzten Meldung, Blatt „Korrekturen“):\n${correctionLines.join('\n')}\n${once ? `\n${once}\n` : ''}` : ''}${notApproved.length ? `\nHinweis: ${notApproved.length === 1 ? '1 Monat ist' : `${notApproved.length} Monate sind`} noch nicht freigegeben und ${notApproved.length === 1 ? 'kann' : 'können'} sich noch ändern.\n` : ''}\nAnhänge: ${attachments.map((a) => a.filename).join(', ')}\n\nMit freundlichen Grüßen\n${s.user.name}\n${s.org.name}`;
  const res = await sendMail({ to, subject: `Arbeitszeitdaten ${label} – ${s.org.name}`, text, html: layout(`Arbeitszeitdaten ${label}`, `<pre style="white-space:pre-wrap;font:inherit">${escapeHtml(text)}</pre>`, { name: s.org.name, color: (s.org.theme as { primary?: string })?.primary }), template: 'payroll_export', orgId: s.org.id, attachments, replyTo: s.user.email ?? undefined });
  if (!res.ok) return fail(502, `Versand fehlgeschlagen: ${res.error}`);
  await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'export.send', 'period', null, null, { year: b.year, month: b.month, to, attachments: attachments.map((a) => a.filename) });
  if (b.remember && b.to && b.to !== s.org.payroll_email && hasRole(s.user, 'admin')) {
    await db.query(`update zt_orgs set payroll_email = $2, updated_at = now() where id = $1`, [s.org.id, b.to]);
    await audit(db, { id: s.user.id, email: s.user.email, ip: clientIp() }, s.org.id, 'org.update', 'org', s.org.id, { payroll_email: s.org.payroll_email }, { payrollEmail: b.to });
  }
  // what the mail holds counts as handed over, corrections of earlier months included
  const sent = approvalsIn(data, corrected);
  const done = b.markExported ? await markExported(db, s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b, sent, openPayItems(items, late)) : { count: 0 };
  return json({ ok: true, to, attachments: attachments.map((a) => a.filename), exported: done.count, items: 'items' in done ? done.items : 0, notApproved: notApproved.length, preview: res.previewText ? true : false });
});

/** Days nobody explained: the figures are final, but payroll should know about them. */
function gapsText(e: Parameters<typeof withoutTimes>[0]): string {
  const days = withoutTimes(e);
  if (!days.length) return '';
  return ` [${days.length === 1 ? '1 Tag' : `${days.length} Tage`} ohne Zeiten: ${days.slice(0, 5).map((d) => fmtDate(d, { year: false })).join(', ')}${days.length > 5 ? ' …' : ''}]`;
}

const signed = (n: number) => `${n > 0 ? '+' : ''}${fmtNumber(n)}`;
