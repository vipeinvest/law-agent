import 'server-only';
import { PDFDocument, rgb } from 'pdf-lib';
import { contractsBetween } from '@/domain/contract';
import { isDriver } from '@/domain/driver';
import { isYouth } from '@/domain/youth';
import { forFarm } from '@/domain/farm';
import { entryNetMinutes } from '@/domain/rules';
import { absencesOf } from '@/domain/workday';
import { formatMinutes, isoWeekKey, toISODate, toLocalTime } from '@/domain/time';
import type { DayResult, TimeEntry } from '@/domain/types';
import { isTravel } from '@/domain/types';
import { fmtDate, fmtDateTime, fmtMonth, placeLabel, TYPE_LABELS, WEEKDAYS_SHORT } from '../format';
import { isOpen, modelsOf, specialWork, withoutSheet, type CarriedOver, type Inspection, type InspectionPerson } from '../inspection';
import { hexToRgb, orgRules, type OrgRow } from '../org';
import { monthKey, type EvaluatedPeriod } from '../period';
import { confirmationLines } from './journal-pdf';
import { A4, ensure, M, newPage, text, type Ctx } from './pdf-page';
import { embedFonts, fit, wrap } from './pdf-text';

const GREY: [number, number, number] = [0.38, 0.38, 0.38];
const WIDTH = A4[0] - 2 * M;
const SCOPE = { all: 'alle Mitarbeiter:innen mit Zeiterfassung', team: 'das Team der erstellenden Person', selected: 'ausgewählte Mitarbeiter:innen' };
const people = (n: number) => `${n} ${n === 1 ? 'Person' : 'Personen'}`;

/**
 * The records of a period for an inspection. Only what the law asks for: no reasons for absences, no notes, balances or
 * addresses, and none of the program's own findings – the first page says so.
 */
export async function buildInspectionPdf(org: OrgRow, inspection: Inspection, createdBy: string): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const { font, bold } = await embedFonts(doc);
  const theme = org.theme as { primary?: string; appName?: string } | null;
  const [r, g, b] = hexToRgb(theme?.primary || '#1f5f5b') ?? [31, 95, 91];
  const tz = org.time_zone;
  const now = new Date().toISOString();
  const range = `${fmtMonth(...ym(inspection.from))}${inspection.from === inspection.to ? '' : ` bis ${fmtMonth(...ym(inspection.to))}`}`;
  doc.setTitle(`Arbeitszeitaufzeichnungen ${org.name}, ${range}`);
  doc.setAuthor(org.legal_name || org.name);
  doc.setCreator('Fairhours – Arbeitszeiterfassung');

  let heading = '';
  const ctx: Ctx = {
    doc,
    page: undefined as never,
    font,
    bold,
    y: 0,
    pageNo: 0,
    brand: [r / 255, g / 255, b / 255],
    header: () => {
      ctx.page.drawRectangle({ x: 0, y: A4[1] - 26, width: A4[0], height: 26, color: rgb(...ctx.brand) });
      const title = fit(bold, 9, heading, 330);
      const x = A4[0] - M - bold.widthOfTextAtSize(title, 9);
      ctx.page.drawText(title, { x, y: A4[1] - 17, size: 9, font: bold, color: rgb(1, 1, 1) });
      ctx.page.drawText(fit(bold, 10, org.legal_name || org.name, x - M - 12), { x: M, y: A4[1] - 17, size: 10, font: bold, color: rgb(1, 1, 1) });
      ctx.y = A4[1] - 54;
    },
  };

  // the page numbers of the contents are only known once everything else is there
  const contents: Array<{ page: Ctx['page']; y: number; target: () => number }> = [];
  const firstPage = new Map<InspectionPerson, number>();
  let specialPage = 0;

  heading = `Arbeitszeitaufzeichnungen, ${range}`;
  newPage(ctx);
  const special = specialWork(inspection);
  cover(ctx, org, inspection, { range, createdBy, now, autoBreaks: inspection.people.some((p) => p.months.some((m) => m.summary.days.some((d) => d.autoBreakMinutes > 0))) });
  peopleTable(ctx, inspection, (p) => contents.push({ page: ctx.page, y: ctx.y, target: () => firstPage.get(p)! }));
  for (const b of withoutSheet(inspection)) paragraph(ctx, `${b.name}: ${carriedText(b)}`);
  ensure(ctx, 30);
  ctx.y -= 8;
  text(ctx, forFarm(orgRules(org), special.length ? `Arbeit an Sonn- und Feiertagen (§ 25 ARG): ${special.length} ${special.length === 1 ? 'Buchung' : 'Buchungen'}` : 'Arbeit an Sonn- und Feiertagen (§ 25 ARG): keine aufgezeichnet'), M, 9);
  if (special.length) contents.push({ page: ctx.page, y: ctx.y, target: () => specialPage });

  const today = toISODate(now, tz);
  for (const p of inspection.people) {
    const weeks = new Map<string, number>();
    const all = p.months.flatMap((m) => m.summary.days).filter((d) => shown(d, today));
    for (const d of all) weeks.set(isoWeekKey(d.date), (weeks.get(isoWeekKey(d.date)) ?? 0) + d.workedMinutes);
    const daysIn = new Map<string, number>();
    for (const d of all) daysIn.set(isoWeekKey(d.date), (daysIn.get(isoWeekKey(d.date)) ?? 0) + 1);
    const lastOf = new Map(all.map((d) => [isoWeekKey(d.date), d.date]));
    for (const m of p.months) {
      heading = `${m.user.name}, ${fmtMonth(m.summary.year, m.summary.month)}`;
      newPage(ctx);
      if (!firstPage.has(p)) firstPage.set(p, doc.getPageCount());
      monthSheet(ctx, m, today, (d) => {
        const key = isoWeekKey(d.date);
        return lastOf.get(key) === d.date ? { minutes: weeks.get(key)!, partial: daysIn.get(key)! < 7 } : null;
      }, p.clock?.break_started_at ?? null, monthKey(m.summary.year, m.summary.month) === inspection.from ? inspection.before.filter((b) => b.userId === p.user.id) : []);
      await new Promise((next) => setImmediate(next)); // a large folder takes a while, others clock in meanwhile
    }
  }
  if (special.length) {
    heading = 'Arbeit an Sonn- und Feiertagen';
    newPage(ctx);
    specialPage = doc.getPageCount();
    specialSheet(ctx, org, special);
  }

  for (const c of contents) {
    ctx.page = c.page;
    ctx.y = c.y;
    text(ctx, String(c.target()), A4[0] - M, 9, { align: 'right' });
  }
  const pages = doc.getPages();
  pages.forEach((page, i) => {
    ctx.page = page;
    ctx.y = 22;
    text(ctx, `Seite ${i + 1} von ${pages.length}`, A4[0] - M, 7.5, { align: 'right', color: GREY });
    text(ctx, `${org.name}, Arbeitszeitaufzeichnungen ${range}, erstellt ${fmtDateTime(now, tz)} mit Fairhours`, M, 7.5, { color: GREY, maxWidth: WIDTH - 80 });
  });
  return doc.save();
}

const ym = (m: string): [number, number] => [Number(m.slice(0, 4)), Number(m.slice(5, 7))];

const carriedText = ({ entry: e, timeZone: tz }: CarriedOver): string =>
  `Nicht enthalten, weil vor dem Zeitraum begonnen: ${fmtDate(e.date)}, ${toLocalTime(e.startAt!, tz)}${e.endAt ? ` bis ${toLocalTime(e.endAt, tz)}` : ', Ende offen'}${e.type === 'work' ? '' : ` (${TYPE_LABELS[e.type]})`}.`;

function facts(ctx: Ctx, rows: Array<[string, string]>, x = 110): void {
  for (const [k, v] of rows) {
    const lines = wrap(ctx.font, 9, v, WIDTH - x);
    ensure(ctx, lines.length * 13);
    text(ctx, k, M, 9, { color: GREY });
    for (const line of lines) {
      text(ctx, line, M + x, 9);
      ctx.y -= 13;
    }
  }
}

function paragraph(ctx: Ctx, s: string, size = 9): void {
  for (const line of wrap(ctx.font, size, s, WIDTH)) {
    ensure(ctx, size + 4);
    text(ctx, line, M, size);
    ctx.y -= size + 3.5;
  }
  ctx.y -= 3;
}

function cover(ctx: Ctx, org: OrgRow, i: Inspection, o: { range: string; createdBy: string; now: string; autoBreaks: boolean }): void {
  ctx.y -= 14;
  text(ctx, 'Arbeitszeitaufzeichnungen', M, 22, { bold: true });
  ctx.y -= 22;
  text(ctx, o.range, M, 13);
  ctx.y -= 26;
  facts(ctx, [
    ['Betrieb', [org.legal_name || org.name, org.address].filter(Boolean).join(', ')],
    ...(org.uid_number ? [['UID', org.uid_number] as [string, string]] : []),
    ['Umfang', `${people(new Set([...i.people.map((p) => p.user.id), ...i.before.map((b) => b.userId)]).size)}: ${SCOPE[i.scope]}`],
    ['Grundlage', orgRules(org).farm ? 'Landarbeitsgesetz 2021' : '§ 26 AZG, § 25 ARG, § 8 ArbIG'],
    ['Erstellt', `${fmtDateTime(o.now, org.time_zone)} durch ${o.createdBy}`],
  ]);
  ctx.y -= 14;
  text(ctx, 'So sind die Blätter zu lesen', M, 11, { bold: true });
  ctx.y -= 16;
  paragraph(ctx, 'Je Person und Monat gibt es ein Blatt. Die Arbeitszeit ist ohne Pausen angegeben. Eine Buchung, die nach Mitternacht endet, steht am Tag ihres Beginns. Die Wochensumme steht am letzten Tag der Woche; ein Stern zeigt an, dass die Woche nicht zur Gänze im Zeitraum liegt. Steht beim Ende „offen“, läuft die Uhr noch oder es wurde kein Ende aufgezeichnet; diese Zeit ist in keiner Summe enthalten.');
  paragraph(ctx, 'Pausen stehen mit Beginn und Ende. Ist nur ihre Dauer aufgezeichnet, steht sie in Minuten.' + (o.autoBreaks ? ' „Pause laut Vereinbarung“ wurde nicht gebucht, sondern nach der betrieblichen Regelung abgezogen.' : ''));
  paragraph(ctx, '„Abwesend“ steht für Urlaub, Krankenstand, Zeitausgleich und jede andere Abwesenheit. Der Grund ist aus Gründen des Datenschutzes nicht angegeben. Notizen und Zeitsalden sind ebenfalls nicht enthalten.');
  paragraph(ctx, 'Die Mappe gibt die Aufzeichnungen wieder. Automatische Prüfhinweise des Programms zu Höchstarbeitszeit, Pausen und Ruhezeiten sind nicht enthalten.');
  ctx.y -= 10;
}

function band(ctx: Ctx, cols: Array<{ k: string; x: number; r?: boolean }>): void {
  ctx.page.drawRectangle({ x: M - 4, y: ctx.y - 4, width: WIDTH + 8, height: 14, color: rgb(0.93, 0.94, 0.96) });
  for (const c of cols) text(ctx, c.k, c.x, 7.5, { bold: true, align: c.r ? 'right' : 'left' });
  ctx.y -= 16;
}

const RIGHT = A4[0] - M;
function peopleTable(ctx: Ctx, i: Inspection, onRow: (p: InspectionPerson) => void): void {
  const cols = [{ k: 'Name', x: M }, { k: 'Personalnr.', x: M + 165 }, { k: 'Vertrag je Woche', x: M + 230 }, { k: 'Arbeitszeitmodell', x: M + 330 }, { k: 'Seite', x: RIGHT, r: true }];
  ensure(ctx, 70);
  text(ctx, 'Inhalt', M, 11, { bold: true });
  ctx.y -= 18;
  band(ctx, cols);
  for (const p of i.people) {
    const last = p.months[p.months.length - 1];
    const recordMode = p.months.some((m) => m.employment.recordMode === 'duration_only') && 'nur Dauer';
    cells(ctx, cols, 9, [last.user.name, last.user.personnel_no || '–', contractHours(p.months), [...modelsOf(p.months), recordMode].filter(Boolean).join(', ')], () => onRow(p));
  }
}

/** One row of a table; what does not fit its column goes on in the next line. `then` still draws on the first line. */
function cells(ctx: Ctx, cols: Array<{ k: string; x: number; r?: boolean }>, size: number, values: string[], then?: () => void): void {
  const lines = values.map((v, i) => wrap(ctx.font, size, v, (cols[i + 1] ? cols[i + 1].x - (cols[i + 1].r ? 24 : 0) : RIGHT + 4) - cols[i].x - 5));
  const height = Math.max(...lines.map((l) => l.length)) * (size + 1.5) + 3.5;
  if (ctx.y - height < 40) {
    newPage(ctx);
    band(ctx, cols);
  }
  const top = ctx.y;
  then?.();
  lines.forEach((list, i) =>
    list.forEach((line, n) => {
      ctx.y = top - n * (size + 1.5);
      text(ctx, line, cols[i].x, size);
    }),
  );
  ctx.y = top - height;
}

/** Weekly hours of the contract, all of them when they changed in between. */
function contractHours(months: EvaluatedPeriod[]): string {
  const hours = months.flatMap((m) => contractsBetween(m.employment, m.summary.from, m.summary.to).map((c) => c.contract.weeklyMinutes));
  return `${hours.filter((h, i) => h !== hours[i - 1]).map((h) => formatMinutes(h)).join(', ')} h`;
}
/** Room for the line with the total and what is said below it. */
const TOTALS = 64;

/** Days that are still to come stay out. */
const shown = (d: DayResult, today: string) => d.date <= today || d.entries.length > 0;

function monthSheet(ctx: Ctx, m: EvaluatedPeriod, today: string, week: (d: DayResult) => { minutes: number; partial: boolean } | null, onBreakSince: string | null, before: CarriedOver[]): void {
  const { summary, employment, rules } = m;
  const tz = m.org.time_zone;
  ctx.y -= 6;
  for (const line of wrap(ctx.bold, 14, `${m.user.name}, ${fmtMonth(summary.year, summary.month)}`, WIDTH)) {
    text(ctx, line, M, 14, { bold: true });
    ctx.y -= 16;
  }
  const about = [
    m.user.personnel_no && `Personalnummer ${m.user.personnel_no}`,
    `${contractHours([m])} je Woche`,
    modelsOf([m]).join(', '),
    employment.recordMode === 'duration_only' && forFarm(rules, 'nur Dauer (§ 26 Abs 3 AZG)'),
    employment.azgExempt && forFarm(rules, 'vom AZG ausgenommen'),
    employment.freelance && 'freier Vertrag',
    isDriver(employment) && 'Ruhezeit nach VO (EG) 561/2006',
    isYouth(employment, summary.from) && 'unter 18 (KJBG)',
    employment.startDate && employment.startDate >= summary.from && `Eintritt ${fmtDate(employment.startDate)}`,
    employment.endDate && employment.endDate <= summary.to && `Austritt ${fmtDate(employment.endDate)}`,
  ];
  for (const line of wrap(ctx.font, 8.5, about.filter(Boolean).join(', '), WIDTH)) {
    text(ctx, line, M, 8.5, { color: GREY });
    ctx.y -= 11;
  }
  ctx.y -= 8;

  const cols = { date: M, start: M + 58, end: M + 92, pause: M + 126, net: M + 258, day: M + 312, week: M + 356, place: M + 368, remark: M + 418 };
  const head = [
    { k: 'Tag', x: cols.date },
    { k: 'Beginn', x: cols.start },
    { k: 'Ende', x: cols.end },
    { k: 'Pause', x: cols.pause },
    { k: 'Arbeitszeit', x: cols.net, r: true },
    { k: 'Tag gesamt', x: cols.day, r: true },
    { k: 'Woche', x: cols.week, r: true },
    { k: 'Ort', x: cols.place },
    { k: 'Vermerk', x: cols.remark },
  ];
  band(ctx, head);
  const days = summary.days.filter((d) => shown(d, today)).map((d) => ({ d, rows: rowsOf(d, m, onBreakSince).map((r) => ({ ...r, place: r.place ? wrap(ctx.font, 7.5, r.place, cols.remark - cols.place - 4) : [], remark: r.remark ? wrap(ctx.font, 7.5, r.remark, RIGHT - cols.remark) : [] })) }));
  const size = (r: { pause: string[]; place: string[]; remark: string[] }) => Math.max(1, r.pause.length, r.place.length, r.remark.length) * 9;
  // a month with many bookings moves closer together to stay on one sheet
  const all = days.flatMap((x) => x.rows);
  const gap = Math.max(0.5, Math.min(3, (ctx.y - 50 - TOTALS - all.reduce((sum, r) => sum + size(r), 0)) / all.length));
  for (const { d, rows } of days) {
    const height = rows.reduce((sum, r) => sum + size(r) + gap, 0);
    const onePage = height < A4[1] - 180;
    if (ctx.y - (onePage ? height : 30) < 50) {
      newPage(ctx);
      band(ctx, head);
    }
    if (onePage && (d.weekday >= 6 || d.isHoliday)) ctx.page.drawRectangle({ x: M - 4, y: ctx.y - height + 9, width: WIDTH + 8, height, color: rgb(0.965, 0.965, 0.975) });
    text(ctx, `${WEEKDAYS_SHORT[d.weekday - 1]} ${fmtDate(d.date, { year: false })}`, cols.date, 8);
    rows.forEach((r, i) => {
      if (ctx.y - size(r) < 40) {
        newPage(ctx);
        band(ctx, head);
      }
      const y = ctx.y;
      text(ctx, r.start, cols.start, 8);
      text(ctx, r.end, cols.end, 8);
      text(ctx, r.net, cols.net, 8, { align: 'right' });
      if (i === rows.length - 1) {
        if (d.entries.some((e) => e.endAt || !e.startAt)) text(ctx, formatMinutes(d.workedMinutes), cols.day, 8, { align: 'right', bold: true });
        const w = week(d);
        if (w) text(ctx, `${formatMinutes(w.minutes)}${w.partial ? '*' : ''}`, cols.week, 8, { align: 'right', bold: true });
      }
      for (const [n, line] of r.pause.entries()) {
        ctx.y = y - n * 9;
        text(ctx, line, cols.pause, 8);
      }
      for (const [n, line] of r.place.entries()) {
        ctx.y = y - n * 9;
        text(ctx, line, cols.place, 7.5);
      }
      for (const [n, line] of r.remark.entries()) {
        ctx.y = y - n * 9;
        text(ctx, line, cols.remark, 7.5);
      }
      ctx.y = y - size(r) - gap;
    });
  }
  ctx.y -= 8;
  ensure(ctx, TOTALS - 8);
  ctx.page.drawLine({ start: { x: M, y: ctx.y + 10 }, end: { x: RIGHT, y: ctx.y + 10 }, thickness: 0.8, color: rgb(...ctx.brand) });
  text(ctx, 'Arbeitszeit im Monat', M, 9, { bold: true });
  text(ctx, `${formatMinutes(summary.workedMinutes)} h`, cols.day, 9, { bold: true, align: 'right' });
  ctx.y -= 16;
  const lines = [
    ...before.map(carriedText),
    ...(summary.travelMinutes && !rules.travelCountsAsWork ? ['Reisezeit ist angeführt, zählt nach der betrieblichen Einstellung aber nicht zur Arbeitszeit.'] : []),
    ...confirmationLines(m),
    ...(isOpen(m) ? ['Der Monat ist noch nicht freigegeben.'] : []),
    ...(m.corrections.length ? [`Nach dem Abschluss auf Antrag geändert: ${m.corrections.length} ${m.corrections.length === 1 ? 'Änderung' : 'Änderungen'}.`] : []),
  ];
  for (const line of lines.flatMap((l) => wrap(ctx.font, 7.5, l, WIDTH))) {
    ensure(ctx, 10);
    text(ctx, line, M, 7.5, { color: GREY });
    ctx.y -= 10;
  }
}

/** Times of the breaks, two to a line. */
function pauseLines(e: TimeEntry, tz: string): string[] {
  if (!e.breaks?.length) return e.breakMinutes ? [`${e.breakMinutes} min`] : [];
  const all = e.breaks.map((b) => `${toLocalTime(b.start, tz)}–${toLocalTime(b.end, tz)}`);
  return all.flatMap((_, i) => (i % 2 ? [] : [all.slice(i, i + 2).join(', ')]));
}

/** How much of the day, never why. */
function awayText(d: DayResult): string {
  const all = absencesOf(d);
  const sum = all.reduce((n, a) => n + a.portion, 0);
  if (!all.length) return '';
  if (sum > 0.99) return 'abwesend';
  return all.length > 1 ? 'teilweise abwesend' : all[0].minutes ? `${formatMinutes(all[0].minutes)} h abwesend` : 'halber Tag abwesend';
}

function rowsOf(d: DayResult, m: EvaluatedPeriod, onBreakSince: string | null): Array<{ start: string; end: string; pause: string[]; net: string; place: string; remark: string }> {
  const tz = m.org.time_zone;
  const free = [d.holidayName, awayText(d)].filter(Boolean).join(', ');
  const rows = d.entries.map((e) => {
    const counts = e.type === 'work' || (isTravel(e.type) && m.rules.travelCountsAsWork);
    const open = !!e.startAt && !e.endAt;
    return {
      start: e.startAt ? toLocalTime(e.startAt, tz) : '–',
      end: open ? 'offen' : e.endAt ? toLocalTime(e.endAt, tz) : '–',
      pause: [...pauseLines(e, tz), ...(e.id === 'clock' && onBreakSince ? [`${toLocalTime(onBreakSince, tz)}–offen`] : [])],
      net: counts && !open ? formatMinutes(entryNetMinutes(e, m.rules)) : '',
      place: placeLabel(e.location),
      remark: e.type === 'work' ? '' : TYPE_LABELS[e.type],
    };
  });
  if (d.autoBreakMinutes > 0) rows.push({ start: '', end: '', pause: [`${d.autoBreakMinutes} min laut Vereinbarung`], net: `-${formatMinutes(d.autoBreakMinutes)}`, place: '', remark: '' });
  if (!rows.length) return [{ start: '', end: '', pause: [], net: '', place: '', remark: free }];
  if (free) rows[0].remark = [free, rows[0].remark].filter(Boolean).join(', ');
  return rows;
}

function specialSheet(ctx: Ctx, org: OrgRow, list: ReturnType<typeof specialWork>): void {
  ctx.y -= 6;
  text(ctx, 'Arbeit an Sonn- und Feiertagen', M, 14, { bold: true });
  ctx.y -= 16;
  paragraph(ctx, forFarm(orgRules(org), 'Buchungen, die in einen Sonntag oder gesetzlichen Feiertag reichen, mit Ort, Dauer und Art der Beschäftigung (§ 25 ARG). Als Art der Beschäftigung ist das gebuchte Projekt angegeben, soweit eines aufgezeichnet ist.'), 8.5);
  ctx.y -= 8;
  const cols = [{ k: 'Tag', x: M }, { k: 'Anlass', x: M + 54 }, { k: 'Name', x: M + 140 }, { k: 'Von – bis', x: M + 242 }, { k: 'Pause', x: M + 303 }, { k: 'Ort', x: M + 362 }, { k: 'Art', x: M + 414 }];
  band(ctx, cols);
  for (const w of list) {
    const e = w.entry;
    const time = e.startAt ? `${toLocalTime(e.startAt, w.timeZone)} – ${e.endAt ? toLocalTime(e.endAt, w.timeZone) : 'offen'}` : `${formatMinutes(e.durationMinutes ?? 0)} h`;
    cells(ctx, cols, 8, [fmtDate(w.date), w.day, w.name, time, pauseLines(e, w.timeZone).join(', '), placeLabel(e.location), w.work ?? '–']);
  }
}
