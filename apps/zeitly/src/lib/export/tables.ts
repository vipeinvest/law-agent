import 'server-only';
import type { DbClient } from '@/db/client';
import { DATE_LABELS } from '@/domain/contract-dates';
import { listPayTerms } from '../all-in';
import { listContractDates } from '../contract-dates';
import { breakKey, breakTimes } from '@/domain/breaks';
import { listDuties } from '../oncall';
import { EXPENSE_KINDS } from '@/domain/expenses';
import { listExpenses } from '../expenses';
import { listSlips } from '../work-slips';
import { totalOf } from '@/domain/work-slip';
import { listJourneys } from '../journeys';
import { expenseState } from './expenses-xlsx';
import { listTrips } from '../trips';
import { routeOf, VEHICLES } from '@/domain/trips';
import { listAvailability } from '../availability';
import { correctionText, listCorrections } from '../correction-store';
import { ABSENCE_LABELS, availabilityText, CORRECTION_LABELS, fmtDate, fmtDateTime, fmtTime, PERIOD_LABELS, placeLabel, TYPE_LABELS } from '../format';
import type { OrgRow } from '../org';
import { listEntriesOf, type AbsenceRow, type PeriodRow, type ProjectRow } from '../repo';
import { listPublishedShifts, listShifts, type ShiftVersion } from '../repo-v2';
import { listVacationBookings } from '../vacation';
import { projectLabel } from './common';

export type Cell = string | number | null;
/** Records of people as somebody reads them, for spreadsheets. */
export interface PersonTable {
  name: string;
  head: string[];
  rows(userIds: string[]): Promise<Array<{ userId: string; cells: Cell[] }>>;
}

const [FIRST, LAST] = ['1900-01-01', '9999-12-31'];
const REQUEST_LABELS = { requested: 'Beantragt', approved: 'Genehmigt', rejected: 'Abgelehnt' };
const SOURCE_LABELS: Record<string, string> = { timer: 'Stempeluhr', manual: 'eingetragen', import: 'Import', correction: 'Korrektur', plan: 'Dienstplan' };
const yes = (v: unknown) => (v ? 'ja' : '');

/** `drafts`: also shifts that nobody was told about yet. */
export function personTables(db: DbClient, org: OrgRow, projects: ProjectRow[], opts: { drafts?: boolean } = {}): PersonTable[] {
  const tz = org.time_zone;
  const at = (v: string | null | undefined) => (v ? fmtDateTime(v, tz) : '');
  const time = (v: string | null) => (v ? fmtTime(v, tz) : '');
  const project = (id: string | null) => (id ? projectLabel(projects, id) : '');
  const all = async <T extends { user_id: string }>(rows: Promise<{ rows: T[] }> | Promise<T[]>, cells: (r: T) => Cell[]) => {
    const r = await rows;
    return (Array.isArray(r) ? r : r.rows).map((x) => ({ userId: x.user_id, cells: cells(x) }));
  };
  return [
    {
      name: 'Buchungen',
      head: ['Datum', 'Beginn', 'Ende', 'Pause min', 'Pause von–bis', 'Dauer min', 'Art', 'Ort', 'Projekt', 'Notiz', 'Quelle'],
      rows: (ids) => all(listEntriesOf(db, org.id, ids, FIRST, LAST), (r) => [fmtDate(r.date), time(r.start_at), time(r.end_at), r.break_minutes, breakKey(breakTimes(r.breaks, tz)), r.duration_minutes, TYPE_LABELS[r.type], placeLabel(r.location), project(r.project_id), r.note, SOURCE_LABELS[r.source] ?? r.source]),
    },
    {
      name: 'Abwesenheiten',
      head: ['Von', 'Bis', 'Art', 'Halber Tag', 'Nur Minuten', 'Status', 'Notiz', 'Entschieden', 'Grund der Ablehnung'],
      rows: (ids) => all(db.query<AbsenceRow & { decided_at: string | null }>(`select * from zt_absences where org_id = $1 and user_id = any($2::uuid[]) and deleted_at is null order by date_from`, [org.id, ids]), (r) => [fmtDate(r.date_from), fmtDate(r.date_to), ABSENCE_LABELS[r.type], yes(r.half_day && !r.minutes), r.minutes ?? null, REQUEST_LABELS[r.status], r.note, at(r.decided_at), r.decision_note ?? null]),
    },
    {
      name: 'Urlaubskonto',
      head: ['Datum', 'Art', 'Tage', 'Grund'],
      rows: (ids) => all(listVacationBookings(db, org.id, ids), (r) => [fmtDate(r.date), r.kind === 'start' ? 'Stand' : 'Korrektur', r.days, r.note]),
    },
    {
      name: 'Zeitkonto',
      head: ['Jahr', 'Monat', 'Was', 'Minuten', 'Grund'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; year: number; month: number; what: string; minutes: number | null; reason: string }>(
            `select user_id, year, month, what, minutes, reason from (
               select user_id, year, month, case kind when 'correction' then 'Korrektur' when 'payout' then 'Guthaben ausbezahlt, ohne Zuschlag' else 'Guthaben ausbezahlt, mit 50 % Zuschlag' end as what, minutes, reason, created_at from zt_account_bookings where org_id = $1 and user_id = any($2::uuid[])
               union all
               select user_id, year, month, case mode when 'pay' then 'Entschieden: Überstunden auszahlen' when 'time' then 'Entschieden: Überstunden als Zeit' else 'Entschieden: Überstunden aufteilen, ausbezahlt werden' end, case when mode = 'split' then pay50 + pay100 + pay_extra end, '', created_at from zt_overtime_decisions where org_id = $1 and user_id = any($2::uuid[])
             ) x order by year, month, created_at`,
            [org.id, ids],
          ),
          (r) => [r.year, r.month, r.what, r.minutes ?? '', r.reason],
        ),
    },
    {
      name: 'Monate',
      head: ['Jahr', 'Monat', 'Status', 'Eingereicht', 'Freigegeben', 'Gegengezeichnet', 'Saldo Start min', 'Saldo Ende min', 'Bemerkung'],
      rows: (ids) =>
        all(
          db.query<PeriodRow & { confirmed_at: string | null }>(
            `select user_id, year, month, status, submitted_at, approved_at, case when countersigned_approval = approved_at then countersigned_at end as confirmed_at, balance_start, balance_end, employee_note from zt_periods where org_id = $1 and user_id = any($2::uuid[]) order by year, month`,
            [org.id, ids],
          ),
          (r) => [r.year, r.month, PERIOD_LABELS[r.status], at(r.submitted_at), at(r.approved_at), at(r.confirmed_at), r.balance_start, r.balance_end, r.employee_note],
        ),
    },
    {
      name: 'Korrekturanträge',
      head: ['Beantragt', 'Von', 'Änderung', 'Grund', 'Status', 'Entschieden', 'Antwort'],
      rows: (ids) => all(listCorrections(db, org.id, ids), (c) => [at(c.created_at), c.requester_name, correctionText(c, projects), c.reason, CORRECTION_LABELS[c.status], at(c.decided_at), c.decision_note]),
    },
    {
      name: 'Dienstplan',
      head: ['Datum', 'Beginn', 'Ende', 'Pause min', 'Ort', 'Projekt', 'Notiz', 'Stand'],
      rows: (ids) =>
        all(
          opts.drafts ? listShifts(db, org.id, FIRST, LAST, ids) : listPublishedShifts(db, org.id, FIRST, LAST, ids),
          (r) => [fmtDate(r.date), r.start_time, r.end_time, r.break_minutes, placeLabel(r.location), project(r.project_id), r.note, opts.drafts && r.status === 'draft' ? 'Entwurf' : 'veröffentlicht'],
        ),
    },
    {
      name: 'Rufbereitschaft (Plan)',
      head: ['Datum', 'Beginn', 'Ende'],
      rows: async (ids) => (await listDuties(db, org.id, ids, FIRST, LAST)).map((d) => ({ userId: d.userId, cells: [fmtDate(d.date), d.start, d.end] })),
    },
    {
      name: 'Anmeldungen ÖGK (fallweise)',
      head: ['Tag', 'Vermerkt'],
      rows: (ids) => all(db.query<{ user_id: string; date: string; created_at: string }>(`select user_id, to_char(date, 'YYYY-MM-DD') as date, created_at from zt_casual_days where org_id = $1 and user_id = any($2::uuid[]) order by date`, [org.id, ids]), (r) => [fmtDate(r.date), at(r.created_at)]),
    },
    {
      name: 'Fahrten',
      head: ['Datum', 'Von – nach', 'Zweck', 'Fahrzeug', 'Kilometer', 'Mitfahrende', 'Kilometerstand', 'Stand', 'Bezahlt €'],
      rows: async (ids) => (await listTrips(db, org.id, FIRST, LAST, ids)).map((x) => ({ userId: x.userId, cells: [fmtDate(x.date), routeOf(x), x.purpose, VEHICLES[x.vehicle], x.km, x.passengers || null, x.odometer, x.refused ? `nicht übernommen: ${x.refused}` : x.paid ? 'abgerechnet' : 'offen', x.amount] })),
    },
    {
      name: 'Dienstreisen',
      head: ['Beginn', 'Uhrzeit', 'Ende', 'Uhrzeit', 'Ziel', 'Land', 'Zweck', 'Nächte pauschal', 'Bezahlte Essen', 'Stand', 'Taggeld bezahlt €', 'Nächtigungsgeld bezahlt €'],
      rows: async (ids) => (await listJourneys(db, org.id, FIRST, LAST, ids)).map((x) => ({ userId: x.userId, cells: [fmtDate(x.fromDate), x.fromTime, fmtDate(x.toDate), x.toTime, x.destination, x.country ?? 'Inland', x.purpose, x.nights || null, Object.entries(x.meals).sort().map(([d, n]) => `${fmtDate(d)}: ${n}`).join(', ') || null, x.refused ? `nicht übernommen: ${x.refused}` : x.paid ? 'abgerechnet' : x.nothingDue ? 'nichts zu zahlen' : 'offen', x.dayAmount, x.nightAmount] })),
    },
    {
      name: 'Auslagen',
      head: ['Datum', 'Art', 'Zweck', 'Betrag €', 'Beleg', 'Stand'],
      rows: async (ids) => (await listExpenses(db, org.id, FIRST, LAST, ids)).map((x) => ({ userId: x.userId, cells: [fmtDate(x.date), EXPENSE_KINDS[x.kind], x.purpose, x.amount, x.receipt ? 'ja' : 'fehlt', expenseState(x)] })),
    },
    {
      name: 'Arbeitsscheine',
      head: ['Nummer', 'Datum', 'Auftrag', 'Stunden', 'Unterschrieben'],
      rows: async (ids) => (await listSlips(db, org.id, {}, 100_000)).filter((x) => ids.includes(x.userId)).reverse().map((x) => ({ userId: x.userId, cells: [x.no, fmtDate(x.date), x.project ?? x.customer, totalOf(x.lines) / 60, x.signedAt ? 'ja' : 'nein'] })),
    },
    {
      name: 'Verfügbarkeit',
      head: ['Art', 'Wann'],
      rows: async (ids) => Object.entries(await listAvailability(db, org.id, ids, FIRST, LAST)).flatMap(([userId, list]) => list.map((a) => ({ userId, cells: [a.kind === 'no' ? 'kann nicht' : 'arbeitet gern', availabilityText(a)] }))),
    },
    {
      name: 'Anfragen einzuspringen',
      head: ['Gefragt am', 'Schicht', 'Antwort', 'Beantwortet'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; created_at: string; status: string; answered_at: string | null; date: string; start: string; end: string }>(`select user_id, created_at, status, answered_at, offered->>'date' as date, offered->>'start' as start, offered->>'end' as "end" from zt_shift_offers where org_id = $1 and user_id = any($2::uuid[]) order by created_at`, [org.id, ids]),
          (o) => [at(o.created_at), `${fmtDate(o.date)} ${o.start}–${o.end}`, { open: 'offen', accepted: 'zugesagt', declined: 'abgesagt', withdrawn: 'beendet' }[o.status] ?? o.status, at(o.answered_at)],
        ),
    },
    {
      name: 'Schichten abzugeben',
      head: ['Gemeldet am', 'Schicht', 'Stand', 'Beendet'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; created_at: string; status: string; answered_at: string | null; date: string; start: string; end: string }>(`select user_id, created_at, status, answered_at, offered->>'date' as date, offered->>'start' as start, offered->>'end' as "end" from zt_shift_handovers where org_id = $1 and user_id = any($2::uuid[]) order by created_at`, [org.id, ids]),
          (w) => [at(w.created_at), `${fmtDate(w.date)} ${w.start}–${w.end}`, { open: 'offen', withdrawn: 'zurückgezogen', declined: 'abgelehnt', done: 'abgegeben' }[w.status] ?? w.status, at(w.answered_at)],
        ),
    },
    {
      name: 'Schichttausch',
      head: ['Gefragt am', 'Eigene Schicht', 'Dafür', 'Gefragt von', 'Stand', 'Beendet'],
      rows: (ids) =>
        all(
          // both of them, each from their side and without the name of the other
          db.query<{ user_id: string; created_at: string; asked: boolean; status: string; answered_at: string | null; own: ShiftVersion; other: ShiftVersion }>(
            `select user_id, created_at, true as asked, status, answered_at, give as own, take as other from zt_shift_swaps where org_id = $1 and user_id = any($2::uuid[])
             union all select other_id, created_at, false, status, answered_at, take, give from zt_shift_swaps where org_id = $1 and other_id = any($2::uuid[]) order by created_at`,
            [org.id, ids],
          ),
          (w) => [at(w.created_at), `${fmtDate(w.own.date)} ${w.own.start}–${w.own.end}`, `${fmtDate(w.other.date)} ${w.other.start}–${w.other.end}`, w.asked ? 'der Person selbst' : 'Kolleg:in', { open: 'offen', agreed: 'einig, wartet auf Freigabe', done: 'getauscht', declined: 'abgesagt', refused: 'nicht freigegeben', withdrawn: 'beendet' }[w.status] ?? w.status, at(w.answered_at)],
        ),
    },
    {
      name: 'Qualifikationen',
      head: ['Qualifikation', 'Gültig bis'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; name: string; valid_until: string | null }>(`select h.user_id, q.name, h.valid_until from zt_user_qualifications h join zt_qualifications q on q.id = h.qualification_id where h.org_id = $1 and h.user_id = any($2::uuid[]) order by lower(q.name)`, [org.id, ids]),
          (q) => [q.name, q.valid_until ? fmtDate(q.valid_until) : 'unbegrenzt'],
        ),
    },
    {
      name: 'Verzeichnis unter 18',
      head: ['Wohnort', 'Art der Beschäftigung', 'Gesetzliche Vertretung', 'Wohnort der Vertretung', 'Zuletzt geändert'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; residence: string; job: string; guardians: string; guardians_residence: string; updated_at: string }>(`select user_id, residence, job, guardians, guardians_residence, updated_at from zt_youth_records where org_id = $1 and user_id = any($2::uuid[])`, [org.id, ids]),
          (y) => [y.residence, y.job, y.guardians, y.guardians_residence, at(y.updated_at)],
        ),
    },
    {
      name: 'AUVA-Zuschuss',
      head: ['Krankenstand von', 'Bis', 'Zuschuss', 'Vermerkt'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; date_from: string; date_to: string; status: string; created_at: string }>(`select user_id, date_from, date_to, status, created_at from zt_sick_claims where org_id = $1 and user_id = any($2::uuid[]) order by date_from`, [org.id, ids]),
          (c) => [fmtDate(c.date_from), fmtDate(c.date_to), c.status === 'claimed' ? 'beantragt' : 'wird nicht beantragt', at(c.created_at)],
        ),
    },
    {
      name: 'All-in',
      head: ['Gilt ab', 'Gehalt im Monat', 'Davon Grundgehalt', 'Überstundenteiler'],
      rows: async (ids) => (await listPayTerms(db, org.id, ids)).map((t) => ({ userId: t.userId, cells: [`${t.from.slice(5)}/${t.from.slice(0, 4)}`, t.pay, t.base, t.divider] })),
    },
    {
      name: 'Termine im Vertrag',
      head: ['Termin', 'Tag', 'Erinnern ab', 'Erledigt'],
      rows: async (ids) => (await listContractDates(db, org.id, ids)).map((d) => ({ userId: d.userId, cells: [d.label ?? DATE_LABELS[d.kind], fmtDate(d.due), fmtDate(d.remindOn), d.done ? 'ja' : 'nein'] })),
    },
    {
      name: 'Mitteilungen',
      head: ['Gesendet', 'Betreff', 'Text', 'Gelesen'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; created_at: string; title: string; body: string; read_at: string | null }>(`select r.user_id, n.created_at, n.title, n.body, r.read_at from zt_notice_recipients r join zt_notices n on n.id = r.notice_id where n.org_id = $1 and r.user_id = any($2::uuid[]) order by n.created_at`, [org.id, ids]),
          (n) => [at(n.created_at), n.title, n.body, at(n.read_at)],
        ),
    },
    {
      name: 'Vertretungen',
      head: ['Art', 'Person', 'Von', 'Bis'],
      rows: (ids) =>
        all(
          db.query<{ user_id: string; stands_in: boolean; name: string; date_from: string; date_to: string }>(
            `select p.user_id, p.stands_in, u.name, d.date_from, d.date_to from zt_deputies d
               cross join lateral (values (d.user_id, d.deputy_id, false), (d.deputy_id, d.user_id, true)) p(user_id, other, stands_in) join zt_users u on u.id = p.other
              where d.org_id = $1 and p.user_id = any($2::uuid[]) order by d.date_from`,
            [org.id, ids],
          ),
          (d) => [d.stands_in ? 'vertritt' : 'wird vertreten von', d.name, fmtDate(d.date_from), fmtDate(d.date_to)],
        ),
    },
  ];
}
