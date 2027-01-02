import 'server-only';
import ExcelJS from 'exceljs';
import { PDFDocument, rgb } from 'pdf-lib';
import { fmtAmount } from '@/domain/pay-items';
import { formatMinutes, isoWeekday } from '@/domain/time';
import type { ISODate } from '@/domain/types';
import { isTravel } from '@/domain/types';
import { secondName } from '@/domain/project-label';
import { fmtDate, fmtNumber, fmtRange, fmtTime, TYPE_LABELS, WEEKDAYS_SHORT } from '../format';
import { hexToRgb, type OrgRow } from '../org';
import { billOf, type Bill, type ProjectReport, type RatedProject, type ReportLine, type ReportView } from '../project-report';
import { hoursDecimal } from './common';
import { style } from './payroll-xlsx';
import { A4, drawFooter, ensure, M, newPage, text, type Ctx } from './pdf-page';
import { embedFonts, fit, wrap } from './pdf-text';

const GREY: [number, number, number] = [0.38, 0.38, 0.38];
const LINE = 12;
const WIDTH = A4[0] - 2 * M;

interface Span {
  from: ISODate;
  to: ISODate;
  view: ReportView;
}

const times = (l: ReportLine, tz: string) => (l.start && l.end ? `${fmtTime(l.start, tz)}–${fmtTime(l.end, tz)}` : '');
/** What was done, as far as the customer may read it. */
const work = (l: ReportLine, v: ReportView) => [isTravel(l.type) && TYPE_LABELS.travel, v.notes && l.done].filter(Boolean).join(': ') || TYPE_LABELS.work;
const billed = (p: RatedProject, r: ProjectReport, { from, to, view }: Span): Bill | null => (view.amounts ? billOf(p, r.lines, from, to) : null);

/** The hours of a project on paper, to go with the invoice or to be signed by the customer. */
export async function buildProjectPdf(org: OrgRow, project: RatedProject, report: ProjectReport, { from, to, view }: Span): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, bold } = await embedFonts(doc);
  const [r, g, b] = hexToRgb((org.theme as { primary?: string } | null)?.primary || '#1f5f5b') ?? [31, 95, 91];
  const company = org.legal_name || org.name;
  const tz = org.time_zone;
  doc.setTitle(`Stundennachweis ${project.name} ${fmtRange(from, to)}`);
  doc.setAuthor(company);
  doc.setCreator('Fairhours – Arbeitszeiterfassung');

  // columns from left to right; what was done takes the room that is left
  const cols: Array<{ head: string; x: number; width: number; cell: (l: ReportLine) => string }> = [];
  let x = M;
  const column = (head: string, width: number, cell: (l: ReportLine) => string) => {
    cols.push({ head, x, width: width - 8, cell });
    x += width;
  };
  column('Datum', 78, (l) => `${WEEKDAYS_SHORT[isoWeekday(l.date) - 1]} ${fmtDate(l.date)}`);
  if (view.times) column('Zeit', 74, (l) => [times(l, tz), l.pause > 0 && `Pause ${formatMinutes(l.pause)}`].filter(Boolean).join(' '));
  if (view.names) column('Person', 130, (l) => l.name);
  column('Leistung', A4[0] - M - 50 - x, (l) => work(l, view));
  const tableHead = () => {
    for (const c of cols) text(ctx, c.head, c.x, 8.5, { bold: true, color: GREY });
    text(ctx, 'Stunden', A4[0] - M, 8.5, { bold: true, color: GREY, align: 'right' });
    ctx.y -= 5;
    ctx.page.drawLine({ start: { x: M, y: ctx.y }, end: { x: A4[0] - M, y: ctx.y }, thickness: 0.8, color: rgb(0.6, 0.6, 0.6) });
    ctx.y -= LINE;
  };
  let inTable = false;
  const ctx: Ctx = {
    doc,
    page: undefined as never,
    font,
    bold,
    y: 0,
    pageNo: 0,
    brand: [r / 255, g / 255, b / 255],
    footerText: [company, org.address, org.uid_number && `UID ${org.uid_number}`].filter(Boolean).join(' · '),
    header: () => {
      ctx.page.drawRectangle({ x: 0, y: A4[1] - 26, width: A4[0], height: 26, color: rgb(...ctx.brand) });
      ctx.page.drawText(fit(bold, 10, company, WIDTH), { x: M, y: A4[1] - 17, size: 10, font: bold, color: rgb(1, 1, 1) });
      ctx.y = A4[1] - 54;
      if (inTable) tableHead();
    },
  };

  newPage(ctx);
  text(ctx, 'Stundennachweis', M, 16, { bold: true });
  ctx.y -= 22;
  for (const [label, value] of [['Kunde', project.customer], ['Projekt', secondName(project) ? `${project.name} (${project.code})` : project.name], ['Zeitraum', fmtRange(from, to)], ['Umfang', report.others ? 'Stunden eines Teams, auf dem Projekt gibt es noch weitere' : '']] as const) {
    if (!value) continue;
    wrap(font, 10, value, WIDTH - 70).forEach((l, i) => {
      if (!i) text(ctx, label, M, 10, { color: GREY });
      text(ctx, l, M + 70, 10);
      ctx.y -= 14;
    });
  }
  ctx.y -= 12;
  tableHead();
  inTable = true;
  for (const l of report.lines) {
    const cells = cols.map((c) => wrap(font, 9, c.cell(l), c.width));
    const rows = Math.max(1, ...cells.map((c) => c.length));
    // a long note may go on over the page, anything else stays together
    ensure(ctx, Math.min(rows, 20) * LINE + 4);
    for (let i = 0; i < rows; i++) {
      if (i) ensure(ctx, LINE);
      cols.forEach((c, k) => cells[k][i] && text(ctx, cells[k][i], c.x, 9));
      if (!i) text(ctx, formatMinutes(l.minutes), A4[0] - M, 9, { align: 'right' });
      ctx.y -= LINE;
    }
    ctx.page.drawLine({ start: { x: M, y: ctx.y + 8 }, end: { x: A4[0] - M, y: ctx.y + 8 }, thickness: 0.3, color: rgb(0.85, 0.85, 0.85) });
    ctx.y -= 2;
  }
  inTable = false;

  const total = report.work + report.travel;
  const sums: Array<[string, string, boolean]> = [];
  if (report.travel && report.work) sums.push(['Arbeit', `${formatMinutes(report.work)} h`, false], [TYPE_LABELS.travel, `${formatMinutes(report.travel)} h`, false]);
  if (view.names && report.people.length > 1) for (const p of report.people) sums.push([p.name, `${formatMinutes(p.minutes)} h`, false]);
  sums.push(['Stunden gesamt', `${formatMinutes(total)} h`, true]);
  const bill = billed(project, report, { from, to, view });
  const price = (x: Bill['parts'][number]) => x.months ? x.label : `${fmtNumber(hoursDecimal(x.minutes))} h × ${fmtAmount(x.rate, 'eur')}`;
  if (bill?.parts.length === 1) sums.push([`${price(bill.parts[0])}, netto`, fmtAmount(bill.amount, 'eur'), true]);
  else if (bill) {
    for (const x of bill.parts) sums.push([`${x.label}: ${price(x)}`, fmtAmount(x.amount, 'eur'), false]);
    sums.push(['Betrag netto', fmtAmount(bill.amount, 'eur'), true]);
  }
  ctx.y -= 10;
  ensure(ctx, Math.min(sums.length * 15, 300) + 70);
  for (const [label, value, strong] of sums) {
    ensure(ctx, 15);
    const from = A4[0] / 2 - 70;
    text(ctx, label, from, 10, { bold: strong, maxWidth: A4[0] - M - from - (strong ? bold : font).widthOfTextAtSize(value, 10) - 8 });
    text(ctx, value, A4[0] - M, 10, { bold: strong, align: 'right' });
    ctx.y -= 15;
  }
  ctx.y -= 40;
  ensure(ctx, 20);
  for (const [label, from] of [['Datum', M], ['Unterschrift Kunde', M + 180]] as const) {
    ctx.page.drawLine({ start: { x: from, y: ctx.y + 11 }, end: { x: label === 'Datum' ? M + 150 : A4[0] - M, y: ctx.y + 11 }, thickness: 0.6, color: rgb(0.5, 0.5, 0.5) });
    text(ctx, label, from, 8.5, { color: GREY });
  }
  drawFooter(ctx);
  return doc.save();
}

/** The same as a workbook, with figures to go on calculating. */
export async function buildProjectReportXlsx(org: OrgRow, project: RatedProject, report: ProjectReport, span: Span): Promise<Uint8Array> {
  const { view } = span;
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  const bill = billed(project, report, span);
  const pauses = view.times && report.lines.some((l) => l.pause > 0);
  const ws = wb.addWorksheet('Stundennachweis');
  ws.columns = [
    { header: 'Datum', key: 'date' },
    ...(view.times ? [{ header: 'Von', key: 'start' }, { header: 'Bis', key: 'end' }] : []),
    ...(pauses ? [{ header: 'Pause', key: 'pause' }] : []),
    ...(view.names ? [{ header: 'Person', key: 'name' }] : []),
    { header: 'Art', key: 'type' },
    ...(view.notes ? [{ header: 'Leistung', key: 'note' }] : []),
    { header: 'h:mm', key: 'hm' },
    { header: 'Stunden', key: 'h' },
  ];
  const time = (at: string | null) => (at ? fmtTime(at, org.time_zone) : '');
  for (const l of report.lines) ws.addRow({ date: fmtDate(l.date), start: time(l.start), end: time(l.end), pause: l.pause > 0 ? formatMinutes(l.pause) : '', name: l.name, type: isTravel(l.type) ? TYPE_LABELS.travel : TYPE_LABELS[l.type], note: l.done, hm: formatMinutes(l.minutes), h: l.minutes / 60 });
  // the hours themselves, so that they add up to the total, shown with two decimals
  ws.getColumn('h').numFmt = '0.00';
  style(ws);
  const total = report.work + report.travel;
  const sums = wb.addWorksheet('Summen');
  sums.columns = [
    { header: report.others ? 'Summe (nur ein Team)' : 'Summe', key: 'label' },
    { header: 'h:mm', key: 'hm' },
    { header: 'Stunden', key: 'h' },
    ...(bill ? [{ header: 'Betrag netto €', key: 'euro' }] : []),
  ];
  const add = (label: string, minutes: number, h = minutes / 60, euro?: number) => sums.addRow({ label, hm: formatMinutes(minutes), h, euro });
  if (view.names) for (const p of report.people) add(p.name, p.minutes);
  if (report.travel) add(TYPE_LABELS.work, report.work), add(TYPE_LABELS.travel, report.travel);
  const [only, more] = bill?.parts ?? [];
  if (bill && more) for (const x of bill.parts) add(`${x.label} zu ${fmtAmount(x.rate, 'eur')}`, x.minutes, hoursDecimal(x.minutes), x.amount);
  // hours of several rates are each rounded for the amount, so their sum is left as it is
  add(only?.months ? `Gesamt, ${only.label}` : only && !more ? `Gesamt zu ${fmtAmount(only.rate, 'eur')}` : 'Gesamt', total, more ? total / 60 : hoursDecimal(total), bill?.amount);
  sums.getColumn('h').numFmt = '0.00';
  if (bill) sums.getColumn('euro').numFmt = '#,##0.00';
  style(sums);
  sums.lastRow!.font = { bold: true };
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
