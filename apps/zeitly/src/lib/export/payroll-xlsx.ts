import 'server-only';
import ExcelJS from 'exceljs';
import type { OrgRow } from '../org';
import { projectLabel as named } from '@/domain/project-label';
import { ABSENCE_LABELS, absenceLabel, fmtDate, fmtDateTime, fmtMonth, placeLabel, PERIOD_LABELS, TYPE_LABELS } from '../format';
import { hoursDecimal, projectLabel, submittedLabel, type OrgMonth } from './common';
import { csvRows } from './csv';
import { countsTwice, inSalary, itemRow, normalMinutes, paidTwice, twiceText, wageRows, type WageRow } from './wages';
import { onceOnly, type CorrectedMonth } from '../payroll-report';
import { leavingNotes, type Leaving } from '../leaving';
import type { PayItem } from '../pay-items';
import type { TeleworkYear } from '../telework';
import { monthKey } from '../snapshot';
import { staffChanges, type AbsenceSpan } from './staff-changes';
import { agreedOn, contractOn, contractsBetween } from '@/domain/contract';
import { paidOut } from '@/domain/settlement';
import { formatMinutes, toLocalTime } from '@/domain/time';
import { balanceOf } from '@/domain/workday';
import { siteName } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';
import type { CasualWork } from '../casual';
import type { PersonHours } from '../extra-hours';
import { SICK_PAY_NOTE, type SickPayPart } from '../sick-pay';

export function style(ws: ExcelJS.Worksheet): void {
  ws.getRow(1).font = { bold: true };
  ws.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE4EFEE' } };
  ws.views = [{ state: 'frozen', ySplit: 1 }];
  ws.columns.forEach((c) => {
    let max = 10;
    c.eachCell?.({ includeEmpty: false }, (cell) => {
      const l = String(typeof cell.value === 'number' ? Math.round(cell.value * 100) / 100 : (cell.value ?? '')).length;
      if (l > max) max = Math.min(60, l);
    });
    c.width = max + 2;
  });
}

/** What the workbook holds besides the figures of the month. */
export interface PayrollExtras {
  corrected: CorrectedMonth[];
  leaving: Leaving[];
  telework: TeleworkYear[];
  absences: AbsenceSpan[];
  /** Sick leave beyond full pay. */
  sickPay: SickPayPart[];
  /** Days of people hired by the day. */
  casual: CasualWork[];
  /** Items of earlier months that payroll was not told yet. */
  late: PayItem[];
  /** Extra hours of part-time people in the quarter that ends with the month. */
  quarter: PersonHours[];
}

export async function buildPayrollXlsx(org: OrgRow, data: OrgMonth, { corrected = [], leaving = [], telework = [], absences = [], sickPay = [], casual = [], late = [], quarter = [] }: Partial<PayrollExtras> = {}): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  wb.created = new Date();
  const label = fmtMonth(data.year, data.month);
  const settled = data.employees.some((e) => e.summary.settlement);
  const holidays = data.employees.some((e) => e.summary.holidayPaidMinutes);
  const beyond = data.employees.some((e) => e.summary.rosterOverMinutes);
  const corrections = data.employees.some((e) => e.summary.bookings?.some((b) => b.kind === 'correction'));

  // Sheet 1: Übersicht je Mitarbeiter (Dezimalstunden)
  const ws = wb.addWorksheet('Lohnverrechnung');
  ws.columns = [
    { header: 'Personalnr', key: 'pn' },
    { header: 'Name', key: 'name' },
    { header: 'E-Mail', key: 'email' },
    { header: 'Monat', key: 'month' },
    { header: 'Vertrag Wo-Std', key: 'contract' },
    { header: 'Soll h', key: 'target' },
    { header: 'Ist h', key: 'worked' },
    { header: data.employees.every((e) => e.rules.travelCountsAsWork) ? 'davon Reisezeit h' : 'Reisezeit h', key: 'travel' },
    // only where somebody had it: nobody else gets one more column
    ...(data.employees.some((e) => e.summary.rideMinutes) ? [{ header: 'davon nicht selbst gefahren h', key: 'ride' }] : []),
    { header: 'Gutschriften h', key: 'credit' },
    { header: 'Normalstunden h', key: 'normal' },
    { header: 'Mehrarbeit h', key: 'mehr' },
    { header: 'Überstunden gesamt h', key: 'ot' },
    { header: 'ÜSt 50 % h', key: 'ot50' },
    { header: 'ÜSt 100 % h (Indikation)', key: 'ot100' },
    { header: 'Nachtstunden h', key: 'night' },
    { header: 'Sonntagsstunden h', key: 'sunday' },
    { header: 'Feiertagsarbeit h', key: 'holwork' },
    { header: 'Urlaub T', key: 'vac' },
    { header: 'Krankenstand T', key: 'sick' },
    { header: 'Zeitausgleich T', key: 'za' },
    { header: 'Pflegefreistellung T', key: 'care' },
    { header: 'Sonderurlaub T', key: 'special' },
    { header: 'Fortbildung T', key: 'training' },
    { header: 'Unbezahlt T', key: 'unpaid' },
    ...(data.employees.some((e) => e.summary.badWeatherMinutes) ? [{ header: 'Schlechtwetter h (60 %)', key: 'weather' }] : []),
    { header: 'Feiertage T', key: 'hol' },
    { header: 'Telearbeitstage', key: 'remote' },
    { header: 'Saldo Vormonat h', key: 'bstart' },
    { header: 'Saldo Monatsende h', key: 'bend' },
    { header: 'All-in', key: 'allin' },
    ...(data.employees.some((e) => e.employment.freelance) ? [{ header: 'Freier Vertrag', key: 'free' }] : []),
    { header: 'Status', key: 'status' },
    { header: 'Eingereicht', key: 'submitted' },
    { header: 'Freigegeben', key: 'approved' },
    { header: 'Verstöße', key: 'errors' },
    { header: 'Hinweise', key: 'warns' },
    { header: 'davon Korrektur Vormonate h', key: 'bcorr' },
    { header: 'Sonstige Abwesenheit T', key: 'other' },
    { header: 'Rufbereitschaft h', key: 'oncall' },
    { header: 'Austritt', key: 'left' },
    ...(settled
      ? [
          { header: 'ausbezahlt: ÜSt 50 % h', key: 'pay50' },
          { header: 'ausbezahlt: ÜSt 100 % h', key: 'pay100' },
          { header: 'ausbezahlt: Mehrarbeit h', key: 'payx' },
          { header: 'ausbezahlt: Guthaben h', key: 'payout' },
          { header: 'als Zeit behalten h', key: 'kept' },
          { header: 'Zuschlag als Zeit h', key: 'bonus' },
          { header: 'mit All-in abgegolten h', key: 'covered' },
        ]
      : []),
    ...(corrections ? [{ header: 'Korrektur Zeitkonto h', key: 'booked' }] : []),
    ...(holidays ? [{ header: 'ausbezahlt: Feiertagsarbeit h', key: 'holpay' }] : []),
    ...(beyond ? [{ header: 'Dienstplan über Vertrag h', key: 'beyond' }] : []),
  ];
  for (const e of data.employees) {
    const s = e.summary;
    const x = s.settlement;
    ws.addRow({
      pn: e.user.personnel_no || '',
      name: e.user.name,
      email: e.user.email,
      month: `${data.year}-${String(data.month).padStart(2, '0')}`,
      contract: hoursDecimal(agreedOn(e.employment, e.summary.to).weeklyMinutes),
      target: hoursDecimal(s.targetMinutes),
      worked: hoursDecimal(s.workedMinutes),
      travel: hoursDecimal(s.travelMinutes),
      ride: hoursDecimal(s.rideMinutes ?? 0),
      credit: hoursDecimal(s.creditMinutes),
      normal: hoursDecimal(normalMinutes(s)),
      mehr: hoursDecimal(s.mehrarbeitMinutes),
      ot: hoursDecimal(s.overtimeMinutes),
      ot50: hoursDecimal(s.overtime50Minutes),
      ot100: hoursDecimal(s.overtime100Minutes),
      night: hoursDecimal(s.nightMinutes),
      sunday: hoursDecimal(s.sundayMinutes),
      holwork: hoursDecimal(s.holidayMinutes),
      holpay: hoursDecimal(s.holidayPaidMinutes ?? 0),
      beyond: hoursDecimal(s.rosterOverMinutes ?? 0),
      vac: s.absenceDays.vacation,
      sick: s.absenceDays.sick,
      za: s.absenceDays.time_comp,
      care: s.absenceDays.care_leave,
      special: s.absenceDays.special_leave,
      training: s.absenceDays.training,
      unpaid: s.absenceDays.unpaid,
      weather: hoursDecimal(s.badWeatherMinutes ?? 0),
      hol: s.holidayDays,
      remote: s.remoteOnlyDays,
      bstart: hoursDecimal(s.balanceStartMinutes),
      bend: hoursDecimal(s.balanceEndMinutes),
      allin: contractOn(e.employment, e.summary.to).allIn ? 'ja' : '',
      free: e.employment.freelance ? 'ja' : '',
      status: PERIOD_LABELS[e.period?.status ?? 'open'],
      submitted: submittedLabel(e) ?? '',
      approved: e.period?.approved_at ? fmtDateTime(e.period.approved_at, e.org.time_zone) : '',
      errors: s.errorCount,
      warns: s.warnCount,
      bcorr: hoursDecimal(s.balanceCorrectionMinutes ?? 0),
      other: s.absenceDays.other,
      oncall: hoursDecimal(s.oncallMinutes),
      left: e.employment.endDate ? fmtDate(e.employment.endDate) : '',
      ...(x && {
        pay50: hoursDecimal(x.paid50),
        pay100: hoursDecimal(x.paid100),
        payx: hoursDecimal(x.paidExtra),
        payout: hoursDecimal(paidOut(s, 'payout') + paidOut(s, 'payout50')),
        kept: hoursDecimal(x.kept50 + x.kept100 + x.keptExtra),
        bonus: hoursDecimal(x.bonus),
        covered: hoursDecimal(x.covered),
      }),
      booked: hoursDecimal((s.bookings ?? []).reduce((n, b) => n + (b.kind === 'correction' ? b.minutes : 0), 0)),
    });
  }
  style(ws);

  // Sheet 2: Lohnarten (Langformat für Import in LV-Systeme)
  const wl = wb.addWorksheet('Lohnarten-Import');
  wl.columns = [
    { header: 'Personalnr', key: 'pn' },
    { header: 'Name', key: 'name' },
    { header: 'Abrechnungsmonat', key: 'month' },
    { header: 'Lohnart', key: 'code' },
    { header: 'Bezeichnung', key: 'label' },
    { header: 'Menge', key: 'qty' },
    { header: 'Einheit', key: 'unit' },
  ];
  for (const r of wageRows(org, data)) wl.addRow(r);
  style(wl);

  // Bonuses, allowances and deductions once more on their own, with those that came too late for an earlier month
  const items = data.items ?? [];
  if (items.length + late.length) {
    const wp = wb.addWorksheet('Zulagen und Prämien');
    wp.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Monat', key: 'month' },
      { header: 'Lohnart', key: 'code' },
      { header: 'Bezeichnung', key: 'label' },
      { header: 'Menge', key: 'qty' },
      { header: 'Einheit', key: 'unit' },
      { header: 'Hinweis', key: 'hint' },
    ];
    for (const i of items) wp.addRow({ ...itemRow(i), hint: i.reported ? 'schon gemeldet' : '' });
    for (const i of late) wp.addRow({ ...itemRow(i), hint: 'Nachtrag für einen früheren Monat, nicht im Blatt „Lohnarten-Import“' });
    style(wp);
  }

  // Corrections of months that payroll has already
  const differences = corrected.filter((m) => m.rows.length);
  if (differences.length) {
    const wk = wb.addWorksheet('Korrekturen');
    wk.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Monat', key: 'month' },
      { header: 'Lohnart', key: 'code' },
      { header: 'Bezeichnung', key: 'label' },
      { header: 'Bisher gemeldet', key: 'before' },
      { header: 'Neu', key: 'after' },
      { header: 'Differenz', key: 'difference' },
      { header: 'Einheit', key: 'unit' },
      { header: 'Hinweis', key: 'hint' },
    ];
    for (const m of differences) for (const r of m.rows) wk.addRow({ ...r, pn: m.pn, name: m.name, month: monthKey(m.year, m.month), hint: m.year === data.year && m.month === data.month ? 'Dieser Monat ist in dieser Datei neu und vollständig enthalten. Nur eines von beiden verrechnen.' : '' });
    style(wk);
  }

  // Open vacation and time account of people who left in this month
  if (leaving.length) {
    const wa = wb.addWorksheet('Austritte');
    wa.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Letzter Arbeitstag', key: 'end' },
      { header: 'Urlaub offen T', key: 'days' },
      { header: 'Zeitkonto h', key: 'balance' },
      { header: 'Übertrag oder Stand T', key: 'before' },
      { header: 'Anspruch des Jahres T', key: 'entitlement' },
      { header: 'Anteil nach dem Austritt T', key: 'after' },
      { header: 'Korrekturen T', key: 'corrections' },
      { header: 'Verbraucht T', key: 'used' },
      { header: 'Hinweise', key: 'notes' },
    ];
    for (const l of leaving) {
      const v = l.vacation;
      wa.addRow({ pn: l.pn, name: l.name, end: fmtDate(l.endDate), days: l.unknown ? 'nicht bekannt' : v.days, balance: !l.recordsTime ? '' : l.balanceMinutes === null ? 'offen' : hoursDecimal(l.balanceMinutes), before: v.start ? v.start.days : (v.carryOver ?? ''), entitlement: v.start ? '' : v.entitlement, after: -v.after, corrections: v.corrections, used: -v.used, notes: leavingNotes(l).join(' ') });
    }
    style(wa);
  }

  // From when to when somebody was away, and what is new about people: both decide what the month is paid with
  if (absences.length) {
    const wa = wb.addWorksheet('Abwesenheiten');
    wa.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Art', key: 'type' },
      { header: 'Erster Tag', key: 'from' },
      { header: 'Letzter Tag', key: 'to' },
      { header: 'Kalendertage gesamt', key: 'days' },
      { header: 'Halber Tag', key: 'half' },
      ...(absences.some((a) => a.minutes) ? [{ header: 'Nur Stunden', key: 'hours' }] : []),
    ];
    for (const a of absences) wa.addRow({ pn: a.pn, name: a.name, type: ABSENCE_LABELS[a.type], from: fmtDate(a.from), to: fmtDate(a.to), days: a.calendarDays, half: a.halfDay && !a.minutes ? 'ja' : '', hours: a.minutes ? hoursDecimal(a.minutes) : undefined });
    style(wa);
  }
  if (sickPay.length) {
    const wk = wb.addWorksheet('Entgeltfortzahlung');
    wk.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Entgelt', key: 'pay' },
      { header: 'Erster Tag', key: 'from' },
      { header: 'Letzter Tag', key: 'to' },
      { header: 'Arbeitstage', key: 'days' },
    ];
    for (const x of sickPay) wk.addRow({ pn: x.pn, name: x.name, pay: x.pay === 'half' ? 'halb' : 'keines', from: fmtDate(x.from), to: fmtDate(x.to), days: x.days });
    style(wk);
    wk.addRow([]);
    wk.addRow([SICK_PAY_NOTE]);
  }
  if (casual.length) {
    const wf = wb.addWorksheet('Fallweise Beschäftigte');
    wf.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Tag', key: 'date' },
      { header: 'Stunden', key: 'hours' },
      { header: 'Angemeldet', key: 'registered' },
    ];
    for (const x of casual) wf.addRow({ pn: x.pn, name: x.name, date: fmtDate(x.date), hours: hoursDecimal(x.minutes), registered: x.registered ? fmtDate(x.registered) : 'nein' });
    style(wf);
  }
  const changes = staffChanges(data);
  if (changes.length) {
    const wc = wb.addWorksheet('Änderungen');
    wc.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Datum', key: 'date' },
      { header: 'Was', key: 'what' },
      { header: 'Bisher', key: 'before' },
      { header: 'Neu', key: 'after' },
    ];
    for (const c of changes) wc.addRow({ ...c, date: fmtDate(c.date) });
    style(wc);
  }

  // Which extra hours were not made up for within the quarter
  if (quarter.length) {
    const wq = wb.addWorksheet(`Mehrarbeit ${data.month / 3}. Quartal`);
    wq.columns = [
      { header: 'Personalnr', key: 'pn' },
      { header: 'Name', key: 'name' },
      { header: 'Mehrarbeit im Quartal h', key: 'extra' },
      { header: 'davon nicht ausgeglichen h', key: 'open' },
      { header: 'Zeitausgleich dafür noch geplant h', key: 'planned' },
    ];
    for (const q of quarter) wq.addRow({ pn: q.pn ?? '', name: q.name, extra: hoursDecimal(q.extra), open: hoursDecimal(q.open), planned: hoursDecimal(q.planned) });
    style(wq);
  }

  // Days worked from home only since January, for the wage slip of the year
  if (telework.length) {
    const wt = wb.addWorksheet(`Telearbeit ${data.year}`);
    const name = (m: number) => fmtMonth(data.year, m).split(' ')[0];
    wt.columns = [{ header: 'Personalnr', key: 'pn' }, { header: 'Name', key: 'name' }, ...telework[0].months.map((_, i) => ({ header: name(i + 1), key: `m${i}` })), { header: `Summe bis ${name(data.month)}`, key: 'total' }, { header: 'Hinweis', key: 'hint' }];
    for (const t of telework) wt.addRow({ pn: t.pn, name: t.name, ...Object.fromEntries(t.months.map((n, i) => [`m${i}`, n])), total: t.total, hint: t.open.length ? `noch nicht freigegeben: ${t.open.map(name).join(', ')}` : '' });
    style(wt);
  }

  // Sheet 3: Tage
  const wd = wb.addWorksheet('Tage');
  wd.columns = [
    { header: 'Personalnr', key: 'pn' },
    { header: 'Name', key: 'name' },
    { header: 'Datum', key: 'date' },
    { header: 'Wochentag', key: 'wd' },
    { header: 'Feiertag', key: 'hol' },
    { header: 'Abwesenheit', key: 'abs' },
    { header: 'Beginn', key: 'first' },
    { header: 'Ende', key: 'last' },
    { header: 'Pause min', key: 'break' },
    { header: 'Ist h', key: 'worked' },
    { header: 'Soll h', key: 'target' },
    { header: 'Gutschrift h', key: 'credit' },
    { header: 'Differenz h', key: 'diff' },
    { header: 'Nacht h', key: 'night' },
    { header: 'Orte', key: 'loc' },
    { header: 'Auffälligkeiten', key: 'viol' },
  ];
  const WD = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  for (const e of data.employees) {
    for (const d of e.summary.days) {
      if (!d.isWorkDay && d.workedMinutes === 0 && !d.absenceType) continue;
      wd.addRow({
        pn: e.user.personnel_no || '',
        name: e.user.name,
        date: fmtDate(d.date),
        wd: WD[d.weekday - 1],
        hol: d.holidayName || '',
        abs: absenceLabel(d),
        first: d.firstStart ? toLocalTime(d.firstStart, e.org.time_zone) : '',
        last: d.lastEnd ? toLocalTime(d.lastEnd, e.org.time_zone) : '',
        break: d.breakMinutes,
        worked: hoursDecimal(d.workedMinutes),
        target: hoursDecimal(d.targetMinutes),
        credit: hoursDecimal(d.creditMinutes),
        diff: hoursDecimal(balanceOf(d)),
        night: hoursDecimal(d.nightMinutes),
        loc: Object.keys(d.locations).map((l) => placeLabel(l)).join(', '),
        viol: d.violations.filter((v) => v.severity !== 'info').map((v) => v.message).join(' | '),
      });
    }
  }
  style(wd);

  // Sheet 4: Buchungen (Rohdaten)
  const wb2 = wb.addWorksheet('Buchungen');
  wb2.columns = [
    { header: 'Personalnr', key: 'pn' },
    { header: 'Name', key: 'name' },
    { header: 'Datum', key: 'date' },
    { header: 'Beginn', key: 'start' },
    { header: 'Ende', key: 'end' },
    { header: 'Pause min', key: 'break' },
    { header: 'Dauer h', key: 'dur' },
    { header: 'Art', key: 'type' },
    { header: 'Ort', key: 'loc' },
    { header: 'Projekt', key: 'proj' },
    { header: 'Kostenstelle', key: 'cc' },
    { header: 'Notiz', key: 'note' },
    { header: 'Quelle', key: 'src' },
  ];
  for (const e of data.employees) {
    for (const d of e.summary.days) {
      for (const en of d.entries) {
        const net = en.startAt && en.endAt ? Math.max(0, Math.round((new Date(en.endAt).getTime() - new Date(en.startAt).getTime()) / 60000) - en.breakMinutes) : (en.durationMinutes ?? 0);
        const p = en.projectId ? e.projects.find((x) => x.id === en.projectId) : undefined;
        wb2.addRow({ pn: e.user.personnel_no || '', name: e.user.name, date: fmtDate(d.date), start: en.startAt ? toLocalTime(en.startAt, e.org.time_zone) : '', end: en.endAt ? toLocalTime(en.endAt, e.org.time_zone) : '', break: en.breakMinutes, dur: hoursDecimal(net), type: TYPE_LABELS[en.type], loc: placeLabel(en.location), proj: p ? named(p) : '', cc: p?.cost_center || '', note: en.note || '', src: en.source });
      }
    }
  }
  style(wb2);

  // Sheet 5: Hinweise
  const wh = wb.addWorksheet('Hinweise');
  wh.addRow(['Fairhours – Export Lohnverrechnung', label]);
  wh.addRow(['Betrieb', org.legal_name || org.name]);
  wh.addRow(['Erstellt', fmtDateTime(new Date().toISOString(), org.time_zone)]);
  wh.addRow([]);
  wh.addRow(['Stunden sind Dezimalstunden (7,5 = 7:30). Tage: 0,5 = halber Tag.']);
  const nights = [...new Set(data.employees.filter(({ rules: r }) => r.doubleAtNight !== false).map(({ rules: r }) => (r.overtimeNight ? `${r.overtimeNight.start} bis ${r.overtimeNight.end}` : `${r.nightStart} bis ${r.nightEnd}`)))];
  const restDays = data.employees.some(({ rules: r }) => r.doubleOnRestDays !== false);
  const when = [...(nights.length ? [`in der Nacht (${nights.join(' oder ')})`] : []), ...(restDays || !data.employees.length ? ['am Sonntag', 'am Feiertag'] : [])];
  wh.addRow(['Überstunden: Tagesgrenze (8 h, Gleitzeit 10 h) + Wochengrenze ohne Doppelzählung. Feiertage, Urlaub, Krankenstand und andere bezahlte freie Tage zählen für die Wochengrenze mit, Zeitausgleich nicht; bei Gleitzeit zählt nur die Arbeitszeit. ' + (when.length ? `ÜSt 100 % ist eine Indikation: Überstunden, die ${when.join(', ').replace(/, (?=[^,]*$)/, ' oder ')} liegen; maßgeblich ist der Kollektivvertrag.` : 'Alle Überstunden zählen mit 50 %, wie in den Einstellungen festgelegt.')]);
  if (settled) wh.addRow(['Überstunden sind abgerechnet: Im Blatt „Lohnarten-Import“ stehen nur Stunden, die auszuzahlen sind; sie sind vom Zeitkonto abgezogen. Als Zeit behaltene Stunden stehen mit ihrem Zuschlag am Zeitkonto. „Zeitguthaben ausbezahlt“ ist Guthaben früherer Monate, dessen Zuschlag schon enthalten ist. „Nur Zuschlag“: Die Stunde bleibt Zeitausgleich, auszuzahlen ist allein der Zuschlag.']);
  if (holidays) wh.addRow(['Feiertagsarbeitsentgelt (§ 9 Abs 5 ARG): Stunden an gesetzlichen Feiertagen bis zum Tagessoll, zusätzlich zum bezahlten Feiertag. Sie sind nicht in den Normalstunden enthalten und stehen nicht am Zeitkonto. „Feiertagsarbeit (Zuschlagsbasis)“ zählt alle Stunden an Feiertagen und dient nur für Zuschläge laut Kollektivvertrag.']);
  const both = data.employees.filter((e) => countsTwice(e.summary, e.employment));
  if (both.length) wh.addRow([`Überstunden und Mehrarbeit stehen zugleich im Zeitkonto-Saldo${both.length === data.employees.length ? '' : ` (${both.map((e) => e.user.name).join(', ')})`}. Werden sie ausbezahlt, sind sie dort abzuziehen.`]);
  if (data.employees.some((e) => (e.summary.settlement ? e.summary.settlement.covered : inSalary(e.summary, e.employment).ot50 + inSalary(e.summary, e.employment).ot100) > 0)) wh.addRow(['All-in: Überstunden aus der Zeit mit All-in-Vertrag sind im Blatt „Lohnverrechnung“ ausgewiesen, aber keine Lohnart, weil sie mit dem Gehalt abgegolten sind. Die jährliche Deckungsprüfung ersetzt das nicht.']);
  for (const x of paidTwice(org, data)) wh.addRow([twiceText(x)]);
  const flexi = data.employees.filter((e) => contractsBetween(e.employment, e.summary.from, e.summary.to).some((c) => c.contract.gleitzeit) && e.summary.overtimeMinutes > 0).map((e) => e.user.name);
  if (flexi.length) wh.addRow([`Gleitzeit: Überstunden sind eine Indikation ohne Gleitzeitperiode, bitte prüfen bei ${flexi.join(', ')}.`]);
  if (data.employees.some((e) => e.rules.travelCountsAsWork && e.summary.travelMinutes)) wh.addRow(['Reisezeit ist in Normalstunden, Mehrarbeit und Überstunden bereits enthalten. Nacht-, Sonntags- und Feiertagsstunden sind Zuschlagsbasis und ebenfalls enthalten.']);
  wh.addRow(['Mehrarbeit: Teilzeit – Stunden über Vertragsausmaß bis zur Vollzeitgrenze (§ 19d AZG), Zuschlag 25 % bzw. ZA laut Vereinbarung.']);
  if (data.employees.some((e) => e.summary.differenceMinutes)) wh.addRow(['Mehrarbeit laut KV: Stunden zwischen der Wochenarbeitszeit laut Kollektivvertrag und dem Beginn der Überstunden, z. B. 38,5 bis 40 h. Sieht der Kollektivvertrag dafür keinen oder weniger als 25 % Zuschlag vor, zählen bei Teilzeit gleich viele Stunden je Woche dazu, und zwar die ersten über dem Vertrag (§ 19d Abs 3c AZG). Sie sind in der Spalte „Mehrarbeit“ enthalten und haben eine eigene Lohnart.']);
  if (quarter.length) wh.addRow(['Mehrarbeit im Quartal: Der Zuschlag entfällt für Stunden, die im selben Kalendervierteljahr 1:1 ausgeglichen wurden (§ 19d Abs 3b AZG). Gezählt werden die Wochen, die im Quartal enden. „Nicht ausgeglichen“ ist eine Indikation mit Stand vom Erstellungstag und kommt nicht zu den Lohnarten dazu; geplanter Zeitausgleich ist davon noch nicht abgezogen. Ohne Gleitzeit und All-in; wer im Quartal ausgetreten ist, steht unter Austritte. Andere Zeiträume laut Kollektivvertrag sind nicht berücksichtigt.']);
  wh.addRow([`Zeitkonto-Saldo: Vormonatssaldo + Ist + Gutschriften − Soll${settled ? ' − ausbezahlte und abgegoltene Stunden + Zuschlag als Zeit' : ''}${holidays ? ' − ausbezahlte Feiertagsarbeit' : ''}${beyond ? ' + Stunden, die der Dienstplan über den Vertrag hinaus vorsieht (sie stecken im Soll, geschuldet ist nur der Vertrag)' : ''}${corrections ? ' + Korrektur Zeitkonto' : ''}. Zeitausgleichstage reduzieren den Saldo um das Tagessoll. „davon Korrektur Vormonate“: im Vormonatssaldo enthaltene spätere Änderung bereits freigegebener Monate.`]);
  if (differences.length) wh.addRow(['Korrekturen: Monate, die schon gemeldet waren und danach geändert wurden. Differenz = neu − bisher gemeldet. Den Saldo betrifft das nicht, er ist im laufenden Monat berücksichtigt.']);
  if (leaving.length) wh.addRow(['Austritte: Offener Urlaub in Arbeitstagen am letzten Arbeitstag (§ 10 UrlG), Rest aus Vorjahren voll, das laufende Jahr nach Kalendertagen. Bei unberechtigtem vorzeitigem Austritt gebühren für das laufende Jahr nur vier Wochen anteilig.']);
  const once = onceOnly(corrected, data);
  if (once) wh.addRow([once]);
  wh.addRow(['Lohnarten-Codes sind Vorschläge und in den Einstellungen anpassbar.']);
  wh.addRow(['Status „Freigegeben“ = vom Arbeitgeber geprüft; „Eingereicht“ = vom Mitarbeiter bestätigt, außer es steht „durch …“ dabei (vom Arbeitgeber eingereicht); „Offen“ = Entwurf, Werte können sich noch ändern.']);
  wh.getColumn(1).width = 120;

  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

export async function buildProjectsXlsx(org: OrgRow, data: OrgMonth): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  const ws = wb.addWorksheet('Projekte');
  ws.columns = [
    { header: 'Projekt', key: 'proj' },
    { header: 'Kunde', key: 'cust' },
    { header: 'Kostenstelle', key: 'cc' },
    { header: 'Verrechenbar', key: 'bill' },
    { header: 'Stunden gesamt', key: 'h' },
    { header: 'Anteil %', key: 'pct' },
  ];
  // closed months keep their project labels, so a project renamed since then can show up under both names
  const totals = new Map<string, { proj: string; cust: string; cc: string; bill: string; minutes: number }>();
  for (const e of data.employees) {
    for (const [k, m] of Object.entries(e.summary.byProject)) {
      const p = e.projects.find((x) => x.id === k);
      const row = { proj: projectLabel(e.projects, k), cust: p?.customer || '', cc: p?.cost_center || '', bill: p?.billable ? 'ja' : '' };
      const key = JSON.stringify([k, row]);
      totals.set(key, { ...row, minutes: (totals.get(key)?.minutes ?? 0) + m });
    }
  }
  const rows = Array.from(totals.values()).sort((a, b) => b.minutes - a.minutes);
  const all = rows.reduce((a, r) => a + r.minutes, 0) || 1;
  for (const { minutes, ...row } of rows) ws.addRow({ ...row, h: hoursDecimal(minutes), pct: Math.round((minutes / all) * 1000) / 10 });
  style(ws);
  const wm = wb.addWorksheet('Projekt x Mitarbeiter');
  wm.columns = [
    { header: 'Projekt', key: 'proj' },
    { header: 'Kostenstelle', key: 'cc' },
    { header: 'Personalnr', key: 'pn' },
    { header: 'Mitarbeiter', key: 'name' },
    { header: 'Stunden', key: 'h' },
    { header: 'h:mm', key: 'hm' },
  ];
  for (const e of data.employees) {
    for (const [k, m] of Object.entries(e.summary.byProject).sort((a, b) => b[1] - a[1])) {
      const p = e.projects.find((x) => x.id === k);
      wm.addRow({ proj: projectLabel(e.projects, k), cc: p?.cost_center || '', pn: e.user.personnel_no || '', name: e.user.name, h: hoursDecimal(m), hm: formatMinutes(m) });
    }
  }
  style(wm);
  // places that the company named itself, each with a column of its own
  const sites = [...new Set(data.employees.flatMap((e) => Object.keys(e.summary.byLocation) as EntryLocation[]))].filter((l) => siteName(l) !== null).sort((a, b) => a.localeCompare(b, 'de'));
  const wl = wb.addWorksheet('Arbeitsorte');
  wl.columns = [
    { header: 'Mitarbeiter', key: 'name' },
    { header: 'Büro h', key: 'office' },
    { header: 'Telearbeit h', key: 'remote' },
    { header: 'Außendienst h', key: 'field' },
    { header: 'Reine Telearbeitstage', key: 'rd' },
    ...sites.map((l) => ({ header: `${placeLabel(l)} h`, key: l })),
  ];
  for (const e of data.employees) wl.addRow({ name: e.user.name, office: hoursDecimal(e.summary.byLocation.office ?? 0), remote: hoursDecimal(e.summary.byLocation.remote ?? 0), field: hoursDecimal(e.summary.byLocation.field ?? 0), rd: e.summary.remoteOnlyDays, ...Object.fromEntries(sites.map((l) => [l, hoursDecimal(e.summary.byLocation[l] ?? 0)])) });
  style(wl);
  const buf = await wb.xlsx.writeBuffer();
  return new Uint8Array(buf as ArrayBuffer);
}

/** Semicolon CSV (Excel/AT friendly, UTF-8 BOM) in long wage-type format. */
export function buildPayrollCsv(org: OrgRow, data: OrgMonth): string {
  return wageCsv(wageRows(org, data));
}

/** The same columns, with what changed since payroll was told about the month; negative means less. */
export function buildCorrectionsCsv(corrected: CorrectedMonth[], late: PayItem[] = []): string {
  return wageCsv([...corrected.flatMap((m) => m.rows.map((r) => ({ pn: m.pn, name: m.name, month: monthKey(m.year, m.month), code: r.code, label: r.label, qty: r.difference, unit: r.unit }))), ...late.map(itemRow)]);
}

const wageCsv = (rows: WageRow[]): string => csvRows(['Personalnr', 'Name', 'Monat', 'Lohnart', 'Bezeichnung', 'Menge', 'Einheit'], rows.map((r) => [r.pn, r.name, r.month, r.code, r.label, String(r.qty).replace('.', ','), r.unit]));
