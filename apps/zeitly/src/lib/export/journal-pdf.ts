import 'server-only';
import { PDFDocument, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import { contractsBetween } from '@/domain/contract';
import { formatMinutes, toISODate, toLocalTime } from '@/domain/time';
import { absenceLabel, fmtBreaks, fmtDate, fmtDateTime, fmtMonth, placeLabel, TYPE_LABELS, WEEKDAYS_SHORT } from '../format';
import { hexToRgb } from '../org';
import type { EvaluatedPeriod } from '../period';
import { countersignedAt } from '../countersign';
import { settlementLines } from '../settlement-text';
import { submittedLabel } from './common';
import { A4, drawFooter, ensure, M, newPage, text, type Ctx } from './pdf-page';
import { embedFonts, fit, printable, wrap } from './pdf-text';
import { balanceOf } from '@/domain/workday';
import { forFarm } from '@/domain/farm';
import { onlyHours } from '@/domain/rules';
import { projectLabel } from '@/domain/project-label';

export async function buildJournalPdf(inputs: EvaluatedPeriod[]): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, bold } = await embedFonts(doc);
  doc.setTitle(`Arbeitszeitnachweis ${inputs.length === 1 ? inputs[0].user.name : inputs[0]?.org.name ?? ''}`);
  doc.setAuthor('Fairhours');
  doc.setCreator('Fairhours – Arbeitszeiterfassung');
  for (const input of inputs) {
    renderEmployee(doc, font, bold, input);
    await new Promise((next) => setImmediate(next)); // two hundred sheets take a while, others clock in meanwhile
  }
  return doc.save();
}

function renderEmployee(doc: PDFDocument, font: PDFFont, bold: PDFFont, input: EvaluatedPeriod): void {
  const { org, user, summary, period, projects } = input;
  /** A free contract: nothing about a target or an account. */
  const plain = onlyHours(input.employment, summary);
  const tz = org.time_zone;
  const brandRgb = hexToRgb((org.theme as { primary?: string })?.primary || '#1f5f5b') ?? [31, 95, 91];
  const brand: [number, number, number] = [brandRgb[0] / 255, brandRgb[1] / 255, brandRgb[2] / 255];
  const title = `Arbeitszeitnachweis ${fmtMonth(summary.year, summary.month)}`;
  const ctx: Ctx = {
    doc,
    page: undefined as unknown as PDFPage,
    font,
    bold,
    y: 0,
    pageNo: 0,
    brand,
    footerText: `${org.name} · ${user.name} · ${title} · ${forFarm(input.rules, 'Aufzeichnung gemäß § 26 AZG')} · erstellt ${fmtDateTime(new Date().toISOString(), tz)} mit Fairhours`,
    header: () => {
      ctx.page.drawRectangle({ x: 0, y: A4[1] - 26, width: A4[0], height: 26, color: rgb(brand[0], brand[1], brand[2]) });
      const heading = fit(bold, 9, `${user.name} · ${title}`, 330);
      const headingX = A4[0] - M - bold.widthOfTextAtSize(heading, 9);
      ctx.page.drawText(fit(bold, 10, (org.theme as { appName?: string })?.appName || org.name, headingX - M - 12), { x: M, y: A4[1] - 17, size: 10, font: bold, color: rgb(1, 1, 1) });
      ctx.page.drawText(heading, { x: headingX, y: A4[1] - 17, size: 9, font: bold, color: rgb(1, 1, 1) });
      ctx.y = A4[1] - 50;
    },
  };
  newPage(ctx);

  // title block
  text(ctx, title, M, 16, { bold: true });
  ctx.y -= 18;
  text(ctx, `${org.legal_name || org.name}${org.address ? ' · ' + org.address : ''}${org.uid_number ? ' · UID ' + org.uid_number : ''}`, M, 8.5, { color: [0.35, 0.35, 0.35] });
  ctx.y -= 14;
  const infoLeft = [
    ['Mitarbeiter:in', user.name],
    ['Personalnummer', user.personnel_no || '–'],
    ['E-Mail', user.email ?? '–'],
    ['Wochenarbeitszeit (Vertrag)', contractsBetween(input.employment, summary.from, summary.to).filter((c, i, all) => !i || c.contract.weeklyMinutes !== all[i - 1].contract.weeklyMinutes).map(({ from, contract }, i) => `${i ? `ab ${fmtDate(from, { year: false })} ` : ''}${formatMinutes(contract.weeklyMinutes)} h${contract.weeks ? ' im Schnitt' : ''}`).join(', ')],
    ['Erfassungsart', forFarm(input.rules, input.employment.recordMode === 'full' ? 'Beginn, Ende, Pausen (§ 26 Abs 1 AZG)' : 'Nur Dauer (§ 26 Abs 3 AZG)')],
  ];
  const infoRight = [
    ['Zeitraum', `${fmtDate(summary.from)} – ${fmtDate(summary.to)}`],
    ['Status', period ? ({ open: 'Offen', submitted: 'Eingereicht', approved: 'Freigegeben', exported: 'Exportiert', reopened: 'Wieder geöffnet' } as Record<string, string>)[period.status] : 'Offen (Entwurf)'],
    ['Eingereicht', period?.submitted_at ? `${submittedLabel(input)}${input.submission?.by === 'employee' && period.submitted_ip ? ' · IP ' + period.submitted_ip : ''}` : '–'],
    ['Freigegeben', period?.approved_at ? `${fmtDateTime(period.approved_at, tz)}${input.approverName ? ' · ' + input.approverName : ''}` : '–'],
    ...(plain ? [] : [['Saldo Vormonat', `${formatMinutes(summary.balanceStartMinutes, { sign: true })} h`]]),
  ];
  const startY = ctx.y;
  for (const [k, v] of infoLeft) {
    text(ctx, k, M, 8, { color: [0.4, 0.4, 0.4] });
    text(ctx, v, M + 120, 8.5, { maxWidth: 140 });
    ctx.y -= 12;
  }
  ctx.y = startY;
  for (const [k, v] of infoRight) {
    text(ctx, k, M + 290, 8, { color: [0.4, 0.4, 0.4] });
    text(ctx, v, M + 370, 8.5, { maxWidth: 150 });
    ctx.y -= 12;
  }
  ctx.y -= 10;

  // day table
  const cols = [
    { k: 'Datum', x: M, w: 56 },
    { k: 'Beginn', x: M + 58, w: 34 },
    { k: 'Ende', x: M + 94, w: 34 },
    { k: 'Pause', x: M + 130, w: 32, r: true },
    { k: 'Netto', x: M + 170, w: 34, r: true },
    { k: 'Soll', x: M + 208, w: 32, r: true },
    { k: 'Diff', x: M + 246, w: 36, r: true },
    { k: 'Art / Ort', x: M + 290, w: 90 },
    { k: 'Projekt / Bemerkung', x: M + 384, w: 132 },
  ];
  const drawHead = () => {
    ensure(ctx, 30);
    ctx.page.drawRectangle({ x: M - 4, y: ctx.y - 4, width: A4[0] - 2 * M + 8, height: 14, color: rgb(0.93, 0.94, 0.96) });
    for (const c of cols) if (!plain || (c.k !== 'Soll' && c.k !== 'Diff')) text(ctx, c.k, c.r ? c.x + c.w : c.x, 7.5, { bold: true, align: c.r ? 'right' : 'left' });
    ctx.y -= 16;
  };
  drawHead();
  for (const d of summary.days) {
    const rows: Array<{ start: string; end: string; pause: string; net: string; kind: string; note: string; breaks?: string }> = [];
    const timed = d.entries.filter((e) => e.startAt && e.endAt);
    for (const e of d.entries) {
      const net = e.startAt && e.endAt ? Math.max(0, Math.round((new Date(e.endAt).getTime() - new Date(e.startAt).getTime()) / 60000) - e.breakMinutes) : (e.durationMinutes ?? 0);
      const proj = e.projectId ? projects.find((p) => p.id === e.projectId)?.code : '';
      rows.push({
        start: e.startAt ? toLocalTime(e.startAt, tz) : '',
        end: e.endAt ? toLocalTime(e.endAt, tz) : e.startAt ? 'offen' : '',
        pause: e.breakMinutes ? String(e.breakMinutes) : '',
        net: formatMinutes(net),
        kind: `${e.type !== 'work' ? TYPE_LABELS[e.type] + ' · ' : ''}${placeLabel(e.location)}`,
        note: [proj, e.note].filter(Boolean).join(' · '),
        breaks: e.breaks?.length ? fmtBreaks(e, tz) : undefined,
      });
    }
    if (d.autoBreakMinutes > 0) rows.push({ start: '', end: '', pause: String(d.autoBreakMinutes), net: '', kind: 'Pause lt. Vereinbarung', note: 'automatisch abgezogen' });
    const labelParts: string[] = [];
    if (d.holidayName) labelParts.push(d.holidayName);
    if (d.absenceType) labelParts.push(absenceLabel(d, '1/2'));
    if (rows.length === 0) rows.push({ start: '', end: '', pause: '', net: d.workedMinutes ? formatMinutes(d.workedMinutes) : '', kind: labelParts.join(', '), note: '' });
    else if (labelParts.length) rows[0].kind = `${labelParts.join(', ')} · ${rows[0].kind}`;
    const lineH = 11;
    const kinds = rows.map((r) => wrap(font, 7.5, r.kind, cols[7].w));
    const height = rows.reduce((sum, r, i) => sum + lineH + (kinds[i].length - 1) * 9 + (r.breaks ? 9 : 0), 0);
    ensure(ctx, height + 4);
    if (ctx.y === A4[1] - 50) drawHead();
    const weekend = d.weekday >= 6;
    if (weekend || d.isHoliday) ctx.page.drawRectangle({ x: M - 4, y: ctx.y - height + 8, width: A4[0] - 2 * M + 8, height, color: rgb(0.97, 0.97, 0.98) });
    const diff = d.isWorkDay || d.workedMinutes > 0 ? balanceOf(d) : 0;
    rows.forEach((r, i) => {
      if (i === 0) {
        text(ctx, `${WEEKDAYS_SHORT[d.weekday - 1]} ${fmtDate(d.date, { year: false })}`, cols[0].x, 8, { bold: weekend || d.isHoliday ? false : true });
        if (!plain) text(ctx, formatMinutes(d.targetMinutes), cols[5].x + cols[5].w, 8, { align: 'right' });
        if (!plain && (d.isWorkDay || d.workedMinutes > 0) && !d.beforeAccount) text(ctx, formatMinutes(diff, { sign: true }), cols[6].x + cols[6].w, 8, { align: 'right', color: diff < 0 ? [0.7, 0.1, 0.1] : diff > 0 ? [0.05, 0.45, 0.25] : [0.3, 0.3, 0.3] });
      }
      text(ctx, r.start, cols[1].x, 8);
      text(ctx, r.end, cols[2].x, 8);
      text(ctx, r.pause, cols[3].x + cols[3].w, 8, { align: 'right' });
      text(ctx, r.net, cols[4].x + cols[4].w, 8, { align: 'right' });
      text(ctx, r.note, cols[8].x, 7.5, { maxWidth: cols[8].w, color: [0.3, 0.3, 0.3] });
      kinds[i].forEach((line, k) => {
        if (k) ctx.y -= 9;
        text(ctx, line, cols[7].x, 7.5);
      });
      ctx.y -= lineH;
      if (r.breaks) {
        text(ctx, r.breaks, cols[1].x, 7, { color: [0.35, 0.35, 0.35], maxWidth: 440 });
        ctx.y -= 9;
      }
    });
    if (d.entries.length > 1) {
      ensure(ctx, lineH);
      text(ctx, 'Tag gesamt', cols[1].x, 7.5, { color: [0.3, 0.3, 0.3] });
      text(ctx, d.breakMinutes ? String(d.breakMinutes) : '', cols[3].x + cols[3].w, 7.5, { align: 'right', color: [0.3, 0.3, 0.3] });
      text(ctx, formatMinutes(d.workedMinutes), cols[4].x + cols[4].w, 8, { align: 'right', bold: true });
      ctx.y -= lineH;
    }
    const flagged = d.violations.filter((v) => v.severity !== 'info');
    for (const v of flagged) {
      ensure(ctx, lineH);
      text(ctx, `${v.severity === 'error' ? '!' : 'i'} ${v.message} (${v.legalRef})`, cols[1].x, 7, { color: v.severity === 'error' ? [0.7, 0.1, 0.1] : [0.6, 0.4, 0.05], maxWidth: 440 });
      ctx.y -= 10;
    }
  }

  // totals
  ctx.y -= 10;
  const settled = settlementLines(summary);
  ensure(ctx, 145 + settled.length * 11);
  ctx.page.drawLine({ start: { x: M, y: ctx.y + 12 }, end: { x: A4[0] - M, y: ctx.y + 12 }, thickness: 0.8, color: rgb(brand[0], brand[1], brand[2]) });
  text(ctx, 'Monatssummen', M, 10, { bold: true });
  ctx.y -= 14;
  const totals: Array<[string, string]> = [
    ['Sollstunden', formatMinutes(summary.targetMinutes)],
    [input.rules.travelCountsAsWork ? 'Iststunden (inkl. Reisezeit)' : 'Iststunden', formatMinutes(summary.workedMinutes)],
    [input.rules.travelCountsAsWork ? 'davon Reisezeit' : 'Reisezeit (nicht im Ist)', formatMinutes(summary.travelMinutes)],
    ...(summary.rideMinutes ? [['  davon nicht selbst gefahren', formatMinutes(summary.rideMinutes)] as [string, string]] : []),
    ['Gutschriften (Feiertag/Urlaub/Krankenstand …)', formatMinutes(summary.creditMinutes)],
    ['Zeitausgleich verbraucht', formatMinutes(summary.timeCompMinutes)],
    ['Überstunden gesamt', formatMinutes(summary.overtimeMinutes)],
    ['  davon mit 100 %-Indikation (Nacht/So/Feiertag)', formatMinutes(summary.overtime100Minutes)],
    [forFarm(input.rules, 'Mehrarbeit (Teilzeit, § 19d AZG)'), formatMinutes(summary.mehrarbeitMinutes - (summary.differenceMinutes ?? 0))],
    ...(summary.differenceMinutes ? [['Mehrarbeit laut KV (Differenz auf 40 h)', formatMinutes(summary.differenceMinutes)] as [string, string]] : []),
    ['Nacht- / Sonntags- / Feiertagsstunden', `${formatMinutes(summary.nightMinutes)} / ${formatMinutes(summary.sundayMinutes)} / ${formatMinutes(summary.holidayMinutes)}`],
    ['Saldo Vormonat → Monatsende', `${formatMinutes(summary.balanceStartMinutes, { sign: true })} → ${formatMinutes(summary.balanceEndMinutes, { sign: true })}`],
  ];
  totals.splice(-1, 0, ...settled.map(([k, v]): [string, string] => [`  ${k}`, v]));
  if (summary.balanceCorrectionMinutes) totals.push(['  davon Korrektur Vormonate', formatMinutes(summary.balanceCorrectionMinutes, { sign: true })]);
  const right: Array<[string, string]> = [
    ['Arbeitstage gebucht', String(summary.workedDays)],
    ['Feiertage (Arbeitstage)', String(summary.holidayDays)],
    ['Urlaub (Tage)', String(summary.absenceDays.vacation)],
    ['Krankenstand (Tage)', String(summary.absenceDays.sick)],
    ['Zeitausgleich (Tage)', String(summary.absenceDays.time_comp)],
    ['Pflegefreistellung / Sonderurlaub', `${summary.absenceDays.care_leave} / ${summary.absenceDays.special_leave}`],
    ['Fortbildung / Unbezahlt', `${summary.absenceDays.training} / ${summary.absenceDays.unpaid}`],
    ...(summary.badWeatherMinutes ? [['Schlechtwetter (Stunden)', formatMinutes(summary.badWeatherMinutes)] as [string, string]] : []),
    ['Sonstige Abwesenheit (Tage)', String(summary.absenceDays.other)],
    ['Rufbereitschaft (Stunden / Tage)', `${formatMinutes(summary.oncallMinutes)} / ${summary.oncallDays}`],
    ['Reine Telearbeitstage', String(summary.remoteOnlyDays)],
    ['Auffälligkeiten (Verstöße / Hinweise)', `${summary.errorCount} / ${summary.warnCount}`],
  ];
  const y0 = ctx.y;
  for (const [k, v] of totals.filter(([k]) => !plain || /Iststunden|Reisezeit|gefahren|^Nacht/.test(k))) {
    text(ctx, k, M, 8, { color: [0.3, 0.3, 0.3] });
    text(ctx, v, M + 265, 8.5, { align: 'right', bold: true });
    ctx.y -= 11;
  }
  const yEndLeft = ctx.y;
  ctx.y = y0;
  for (const [k, v] of right) {
    text(ctx, k, M + 300, 8, { color: [0.3, 0.3, 0.3] });
    text(ctx, v, A4[0] - M, 8.5, { align: 'right', bold: true });
    ctx.y -= 11;
  }
  ctx.y = Math.min(yEndLeft, ctx.y) - 8;

  // projects
  const projEntries = Object.entries(summary.byProject).filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]);
  if (projEntries.length) {
    ensure(ctx, 20 + projEntries.length * 11);
    text(ctx, 'Projekte / Kostenstellen', M, 9, { bold: true });
    ctx.y -= 12;
    for (const [id, m] of projEntries) {
      const p = projects.find((x) => x.id === id);
      text(ctx, p ? `${projectLabel(p)}${p.cost_center ? ' (' + p.cost_center + ')' : ''}` : 'Ohne Projekt', M, 8, { maxWidth: 300 });
      text(ctx, formatMinutes(m), M + 360, 8, { align: 'right' });
      ctx.y -= 11;
    }
    ctx.y -= 6;
  }

  if (period?.employee_note) {
    ensure(ctx, 30);
    text(ctx, 'Anmerkung Mitarbeiter:in:', M, 8, { bold: true });
    ctx.y -= 11;
    for (const line of wrap(font, 8, period.employee_note, A4[0] - 2 * M)) {
      ensure(ctx, 11);
      text(ctx, line, M, 8);
      ctx.y -= 11;
    }
    ctx.y -= 3;
  }

  if (input.corrections.length) {
    ensure(ctx, 30);
    text(ctx, 'Auf Antrag geändert:', M, 8, { bold: true });
    ctx.y -= 11;
    for (const line of input.corrections.flatMap((c) => wrap(font, 8, `${c.what} · beantragt am ${fmtDate(toISODate(c.requestedAt, tz))}${c.requestedBy ? ` von ${c.requestedBy}` : ''}`, A4[0] - 2 * M))) {
      ensure(ctx, 11);
      text(ctx, line, M, 8);
      ctx.y -= 11;
    }
    ctx.y -= 3;
  }

  // signatures
  ensure(ctx, 100);
  ctx.y -= 20;
  for (const [i, label] of ['Arbeitnehmer:in', 'Arbeitgeber:in / Vorgesetzte:r'].entries()) {
    const x = M + i * 260;
    ctx.page.drawLine({ start: { x, y: ctx.y }, end: { x: x + 220, y: ctx.y }, thickness: 0.6, color: rgb(0.5, 0.5, 0.5) });
    ctx.page.drawText(printable(font, label), { x, y: ctx.y - 10, size: 7.5, font, color: rgb(0.4, 0.4, 0.4) });
  }
  ctx.y -= 24;
  for (const line of confirmationLines(input).flatMap((l) => wrap(font, 7, l, A4[0] - 2 * M))) {
    ensure(ctx, 10);
    text(ctx, line, M, 7, { color: [0.35, 0.35, 0.35] });
    ctx.y -= 9;
  }
  drawFooter(ctx);
}

/** States only what is on record: who confirmed the month, who released it, and what changed in between. */
export function confirmationLines(e: EvaluatedPeriod): string[] {
  const { period, submission } = e;
  if (!period) return [];
  const tz = e.org.time_zone;
  const released = period.approved_at ? `freigegeben am ${fmtDateTime(period.approved_at, tz)}${e.approverName ? ` durch ${e.approverName}` : ''}` : null;
  const out: string[] = [];
  if (submission?.by === 'employee') {
    out.push(`Elektronisch bestätigt durch ${submission.name ?? e.user.name} am ${fmtDateTime(period.submitted_at, tz)}${released ? `; ${released}` : ''}.`);
    if (e.changedAfterSubmission) out.push('Nach der Bestätigung geändert: Buchungen oder Abwesenheiten wurden seither korrigiert.');
    if (e.recalculatedAfterSubmission) out.push('Soll, Gutschriften oder Summen seit der Bestätigung neu berechnet (Vertrag, Dienstplan, Einstellungen, Abrechnung der Überstunden oder die Woche zum Nachbarmonat geändert).');
  } else if (submission) {
    out.push(`Eingereicht am ${submission.by === 'employer' ? `${fmtDateTime(period.submitted_at, tz)} durch ${submission.name ?? 'den Arbeitgeber'}` : `${fmtDateTime(period.submitted_at, tz)} (einreichende Person nicht aufgezeichnet)`}${released ? `; ${released}` : ''}.`);
  } else if (released) {
    out.push(`${released.charAt(0).toUpperCase()}${released.slice(1)}.`);
  }
  const signed = countersignedAt(period);
  if (signed) out.push(`Freigegebene Fassung elektronisch bestätigt durch ${e.user.name} am ${fmtDateTime(signed, tz)}.`);
  else if (released && period.approved_by !== period.user_id && submission?.by !== 'employee' && submission?.by !== 'unknown') out.push('Freigabe durch Arbeitgeber ohne Bestätigung der Arbeitnehmer:in.');
  if (e.differences.length) out.push('Summen und Saldo wie bei der Freigabe gespeichert; Buchungen und Vertragsdaten nachträglich ergänzt.');
  if (out.length) out.push('Änderungen sind im Protokoll nachvollziehbar.');
  return out;
}
