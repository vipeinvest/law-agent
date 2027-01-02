'use client';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import type { PlanCode } from '@/domain/plan-codes';
import { PlanCodes } from './PlanCodes';
import { fmtDate, fmtH, fmtNumber, WEEKDAYS_SHORT } from '@/lib/format';
import { DayHoursFields, dayHoursProblem } from '@/components/DayHoursFields';
import { fmtAmount } from '@/domain/pay-items';
import { isKind, isWageColumn } from '@/domain/employment-kind';
import { leftOfLastYear } from '@/domain/read-text';
import { onOwnDays, type VacationBasis } from '@/domain/vacation-basis';
import { alike, onlyAway, type PlanWeek } from '@/domain/plan-weeks';
import { addDays, toISODate, weekStart } from '@/domain/time';
import { isJob, jobNames, paperName } from '@/domain/staff-papers';
import { beyondWeek, READINESS_WEEK, describeDays, describeWeeks } from '@/domain/contract';
import { DEFAULT_EMPLOYMENT, type OrgRules } from '@/domain/types';
import { LANG_NAMES } from '@/i18n/core';
import { dayTexts, describeDayHours, fitsWeek, readDays, usualDayHours, type DayHours, type DayTexts } from '@/domain/day-hours';
import type { StaffColumns, StaffField, StaffResult, StaffRow } from '@/lib/staff-import';
import { whileOpen } from '@/components/after-trial';
import { describeAway, ListedAbsences } from './ListedAbsences';
import { describeTimes, ListedWeek } from './ListedWeek';

interface Table {
  headers: string[];
  rows: string[][];
}

const FIELDS: Array<[StaffField, string]> = [
  ['name', 'Name *'],
  ['firstName', 'Vorname'],
  ['lastName', 'Nachname'],
  ['email', 'E-Mail'],
  ['personnelNo', 'Personalnummer'],
  ['weeklyHours', 'Wochenstunden'],
  ['workDays', 'Arbeitstage'],
  ['startDate', 'Eintritt'],
  ['probation', 'Probezeit bis'],
  ['fixedTerm', 'Befristet bis'],
  ['allIn', 'All-in-Vertrag'],
  ['vacationDays', 'Urlaubstage im Jahr'],
  ['vacationLeft', 'Resturlaub'],
  ['balance', 'Startsaldo (Stunden)'],
  ['department', 'Abteilung'],
  ['manager', 'Vorgesetzte:r'],
  ['birthDate', 'Geburtsdatum (nur unter 18 gespeichert)'],
  ['phone', 'Telefon'],
  ['lang', 'Sprache'],
  ['hourlyCost', 'Kostensatz je Stunde (mit Lohnnebenkosten)'],
];
const labelOf = (f: StaffField) => FIELDS.find(([x]) => x === f)![1].replace(' *', '');
const daysOf = (r: StaffRow) => (r.weeks ? describeWeeks(r.weeks) : r.byRoster ? 'Dienstplan' : r.dayHours ? describeDayHours(r.workDays, r.dayHours) : describeDays(r.workDays));
/** Begins now, for the first time or again. */
const starts = (r: StaffRow) => r.state === 'new' || r.state === 'back';
const people = (n: number) => `${n} ${n === 1 ? 'Person' : 'Personen'}`;

/** What was read out of a text or a file. */
interface Reading {
  table: Table;
  columns: StaffColumns;
  /** Columns with papers such as "Ausweis gültig bis". */
  qualifications: number[];
  /** Columns with the job of each person. */
  jobs: number[];
  /** Lines that are not wanted. */
  skip: number[];
  above: string[];
  /** Whose line has another one without a name below it. */
  joined?: string[];
  week: string | null;
  /** A plan for several weeks, each like one of its own, and which of them is shown. */
  weeks?: PlanWeek<StaffColumns>[];
  at?: number;
  /** Nothing in the plan says which weeks they are. */
  guessed?: boolean;
  /** What the letters of a plan mean. */
  codes: PlanCode[];
  /** Instead of all the rest: letters somebody has to explain first. */
  ask?: PlanCode[];
  sheets?: string[];
  sheet?: number;
}

/** When people work for whom the list does not say so. */
interface Days {
  byRoster: boolean;
  workDays: number[];
  /** null: all days equally long */
  dayHours: DayHours | null;
}

function StaffImportOpen({ plan, team, building, weekly, usual, year, midMonth, rules }: { /** opened from this week of the roster */ plan: string | null; /** Somebody who leads a team: only its plan, nobody new. */ team: boolean; /** A building company, where the BUAK keeps the vacation of the workers. */ building: boolean; weekly: string; rules: OrgRules; usual: Days & { weeklyMinutes: number }; /** today is not the first of a month */ midMonth: boolean; year: number }) {
  const router = useRouter();
  const [text, setText] = useState('');
  const [table, setTable] = useState<Table | null>(null);
  const [columns, setColumns] = useState<StaffColumns>({});
  const [days, setDays] = useState<Days>({ byRoster: usual.byRoster, workDays: usual.workDays, dayHours: usual.byRoster ? null : usual.dayHours });
  const [texts, setTexts] = useState<DayTexts | null>(dayTexts(days.dayHours));
  const [result, setResult] = useState<StaffResult | null>(null);
  const [invite, setInvite] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fromMonthStart, setFromMonthStart] = useState(false);
  const [leaveAtTerm, setLeaveAtTerm] = useState(false);
  const [readiness, setReadiness] = useState(false);
  const [drive, setDrive] = useState(false);
  const [longWeek, setLongWeek] = useState<boolean>();
  const [leftFromLastYear, setLeftFromLastYear] = useState(false);
  const [vacationBasis, setVacationBasis] = useState<VacationBasis | null>(null);
  const [skip, setSkip] = useState<number[]>([]);
  /** Columns with papers, and those of them that are wanted. */
  const [papers, setPapers] = useState<{ found: number[]; wanted: number[] }>({ found: [], wanted: [] });
  const [source, setSource] = useState<{ above: string[]; joined: string[]; week: string | null; weeks: PlanWeek<StaffColumns>[]; at: number; guessed: boolean; codes: PlanCode[]; sheets: string[]; sheet: number }>({ above: [], joined: [], week: null, weeks: [], at: 0, guessed: false, codes: [], sheets: [], sheet: 0 });
  /** Letters of a plan somebody has to explain first. */
  const [ask, setAsk] = useState<PlanCode[] | null>(null);
  const [showColumns, setShowColumns] = useState(false);
  const [saving, setSaving] = useState(false);
  /** The preview is older than the list: a check did not get through. */
  const [stale, setStale] = useState(false);
  const file = useRef<File | null>(null);
  // corrections follow each other quickly: only the answer to the last question counts
  const asked = useRef(0);
  const byEnter = useRef(false);
  const preview = useRef<HTMLDivElement>(null);
  const summary = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (!byEnter.current || busy || stale) return;
    byEnter.current = false;
    // the field is gone when it was right: on to the next one
    (preview.current?.querySelector<HTMLElement>('input[aria-invalid]') ?? summary.current)?.focus();
  }, [result, busy, stale]);

  async function send<T>(body: object | FormData): Promise<T | null> {
    const mine = ++asked.current;
    setBusy(true);
    setError(null);
    const form = body instanceof FormData;
    const res = await fetch('/api/admin/users/import', { method: 'POST', ...(form ? {} : { headers: { 'content-type': 'application/json' } }), body: form ? body : JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (mine !== asked.current) return null;
    setBusy(false);
    if (res?.ok && d) return d;
    setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    return null;
  }
  async function read(body: object | FormData) {
    setTable(null);
    setResult(null);
    const d = await send<Reading>(body);
    if (!d) return;
    setAsk(d.ask ?? null);
    if (d.ask) return setSource({ above: [], joined: [], week: null, weeks: [], at: 0, guessed: false, codes: [], sheets: d.sheets ?? [], sheet: d.sheet ?? 0 });
    setSource({ above: d.above, joined: d.joined ?? [], week: d.week, weeks: d.weeks ?? [], at: d.at ?? 0, guessed: !!d.guessed, codes: d.codes, sheets: d.sheets ?? [], sheet: d.sheet ?? 0 });
    setPapers({ found: [...d.jobs, ...d.qualifications], wanted: d.qualifications });
    const term = d.columns.fixedTerm;
    // nobody stays when the season or the harvest is over
    setLeaveAtTerm(term != null && /saison|ernte|(?<!\p{L})(?:wein)?lese(?!\p{L})/iu.test([d.table.headers[term], ...d.above].join(' ')));
    const left = d.columns.vacationLeft;
    await check(d.table, d.columns, days, d.skip, left == null ? leftFromLastYear : leftOfLastYear(d.table.headers[left], toISODate(new Date(), 'Europe/Vienna')), d.qualifications, null);
  }
  function readFile(sheet?: number, codes?: Record<string, string>) {
    if (!file.current) return;
    if (!codes) setAsk(null); // another plan: what was typed for the last one is over
    const fd = new FormData();
    fd.append('file', file.current);
    if (sheet !== undefined) fd.append('sheet', String(sheet));
    if (codes) fd.append('codes', JSON.stringify(codes));
    read(fd);
  }
  function readText(codes?: Record<string, string>) {
    file.current = null;
    if (!codes) setAsk(null);
    read({ text, codes });
  }
  async function check(t: Table, c: StaffColumns, d = days, s = skip, old = leftFromLastYear, wanted = papers.wanted, basis = vacationBasis) {
    setTable(t);
    setColumns(c);
    setDays(d);
    setSkip(s);
    setLeftFromLastYear(old);
    setVacationBasis(basis);
    setPapers((p) => ({ ...p, wanted }));
    const missing = !d.byRoster && !d.workDays.length ? 'Bitte mindestens einen Arbeitstag auswählen.' : c.name == null && c.lastName == null ? 'Bitte die Spalte für den Namen auswählen.' : null;
    // the preview stays in its place while a correction is checked
    if (missing || t.headers !== table?.headers) setResult(null);
    if (missing) {
      asked.current++;
      setBusy(false);
      return setError(missing);
    }
    setStale(true);
    const r = await send<StaffResult>({ table: t, columns: c, ...d, workDays: d.workDays.length ? d.workDays : undefined, skip: s, leftFromLastYear: old, vacationBasis: basis ?? undefined, qualifications: wanted, dryRun: true });
    if (!r) return;
    setResult(r);
    setStale(false);
  }
  /** That week of the plan, with what was put right in the one shown. */
  const weekAt = (i: number) => (i === source.at ? { table: table!, columns, skip } : alike(source.weeks[source.at], { table: table!, columns, skip }, source.weeks[i]));
  function showWeek(i: number) {
    const w = weekAt(i);
    setSource({ ...source, at: i, week: source.weeks[i].monday, weeks: source.weeks.map((x, k) => ({ ...x, ...weekAt(k) })) });
    check(w.table, w.columns, days, w.skip);
  }
  /** A plan that does not say so begins in the week of that day. */
  function beginOn(date: string) {
    if (!date) return;
    const by = Math.round((Date.parse(weekStart(date)) - Date.parse(source.weeks[0].monday)) / 86_400_000);
    const weeks = source.weeks.map((w) => ({ ...w, monday: addDays(w.monday, by) }));
    setSource({ ...source, weeks, week: weeks[source.at].monday });
  }
  /** Who works when in that week; null without an answer. */
  async function timesAt(i: number) {
    if (source.weeks[i].empty) return { people: [], away: [], open: source.weeks[i].unread ? ['In dieser Woche ist keine Zeit lesbar'] : [] };
    const w = weekAt(i);
    const r = await send<StaffResult>({ ...w, ...days, workDays: days.workDays.length ? days.workDays : undefined, qualifications: [], dryRun: true });
    return r && {
      people: r.rows.flatMap((x) => (x.state === 'exists' && x.userId && !x.notPlanned && x.times ? [{ userId: x.userId, times: x.times }] : [])),
      open: r.rows.flatMap((x) => (x.state === 'exists' && !x.notPlanned && x.timesOpen && !onlyAway(x.timesOpen) ? [`${x.account ?? x.name} (${x.timesOpen})`] : x.state === 'new' ? [`${x.name} (noch nicht angelegt)`] : x.state === 'error' ? [x.name || `Zeile ${x.row}`] : [])),
      away: r.rows.flatMap((x) => (x.state === 'exists' && !x.notPlanned && x.timesOpen && onlyAway(x.timesOpen) ? [x.account ?? x.name] : [])),
    };
  }
  function setWorkDays(workDays: number[]) {
    const dayHours = usualDayHours({ defaultDayHours: usual.dayHours }, { weeklyMinutes: usual.weeklyMinutes, workDays }) ?? null;
    setTexts(dayTexts(dayHours));
    if (table) check(table, columns, { byRoster: false, workDays, dayHours });
  }
  /** The preview follows as soon as the days make up the week. */
  function typeDays(next: DayTexts | null) {
    setTexts(next);
    const read = next && readDays(days.workDays, next).hours;
    const dayHours = read && fitsWeek(days.workDays, usual.weeklyMinutes, read) ? read : null;
    if (table && JSON.stringify(dayHours) !== JSON.stringify(days.dayHours)) check(table, columns, { ...days, dayHours });
  }
  const leaveOut = (row: number, out: boolean) => table && check(table, columns, days, out ? [...skip, row - 1] : skip.filter((i) => i !== row - 1));
  /** Another text for one cell of the list. */
  function correct(row: number, field: StaffField, value: string) {
    const col = columns[field];
    if (!table || col == null || table.rows[row - 1][col] === value) return;
    check({ headers: table.headers, rows: table.rows.map((r, i) => (i === row - 1 ? r.map((c, k) => (k === col ? value : c)) : r)) }, columns);
  }
  async function save() {
    const wrong = days.byRoster ? null : dayHoursProblem('staff-days', days.workDays, usual.weeklyMinutes, texts);
    if (wrong) {
      document.getElementById(wrong.field)?.focus();
      return setError(wrong.text);
    }
    if (inTurn && longWeek === undefined) {
      document.getElementById('staff-long-week')?.focus();
      return setError('Bitte angeben, ob diese Woche die lange oder die kurze ist.');
    }
    if (result?.askVacation && !vacationBasis) {
      document.getElementById('staff-vacation-5')?.focus();
      return setError('Bitte angeben, wie die Urlaubstage in der Liste gezählt sind.');
    }
    setSaving(true);
    const d = await send<StaffResult>({ table, columns, ...days, longWeek, workDays: days.workDays.length ? days.workDays : undefined, skip, fromMonthStart, leftFromLastYear, vacationBasis: vacationBasis ?? undefined, leaveAtTerm, readiness, drivers: drive, qualifications: papers.wanted, dryRun: false, invite });
    setSaving(false);
    if (!d) return;
    setResult(d);
    router.refresh();
  }
  /** The whole list again out of the company, as long as nobody has records. */
  async function undo() {
    const d = result;
    if (!d || !confirm(`${people(d.created)} wieder entfernen?${d.invited ? ' Verschickte Einladungen gelten dann nicht mehr.' : ''}`)) return;
    setSaving(true);
    setError(null);
    const res = await fetch('/api/admin/users', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: d.ids }) }).catch(() => null);
    const r = await res?.json().catch(() => null);
    setSaving(false);
    if (!res?.ok || !r) return setError(r?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    router.refresh();
    if (table) await check(table, columns);
    if (r.kept.length) setError(`Nicht entfernt: ${r.kept.map((k: { name: string; reason: string }) => `${k.name} (${k.reason})`).join(', ')}`);
  }
  function another() {
    setShowColumns(false);
    setText('');
    setTable(null);
    setResult(null);
    if (source.sheets.length > 1) readFile((source.sheet + 1) % source.sheets.length);
  }

  /** So many hours are full time here, not what was chosen when the company was set up. The preview follows. */
  async function fullTime(minutes: number) {
    setBusy(true);
    const r = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { normalWeeklyMinutes: minutes, fullTimeWeeklyMinutes: minutes, overtimeThresholdWeeklyMinutes: minutes, defaultDayHours: null } }) }).catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError((await r?.json().catch(() => null))?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    router.refresh();
    // days of different length added up to the shorter week
    setTexts(null);
    if (table && !done) await check(table, columns, { ...days, dayHours: null });
  }

  const free = result?.rows.filter((r) => r.state === 'new' && r.free) ?? [];
  const marginal = result?.rows.filter((r) => starts(r) && r.marginal) ?? [];
  const inTurn = !!result?.rows.some((r) => starts(r) && r.weeks && !r.weeksKept);
  // the one for whom it would be the most vacation shows what is meant
  const most = result?.askVacation ? result.rows.flatMap((r) => (starts(r) && r.vacationSaid ? [{ name: r.name, said: r.vacationSaid }] : [])).sort((a, b) => b.said.days / b.said.perWeek - a.said.days / a.said.perWeek)[0] : undefined;
  const longer = result?.rows.filter((r) => starts(r) && beyondWeek({ ...DEFAULT_EMPLOYMENT, weeklyMinutes: r.weeklyMinutes, readinessWeekMinutes: readiness && r.weeklyMinutes > 2400 ? Math.max(READINESS_WEEK, r.weeklyMinutes) : r.readinessWeekMinutes }, rules) > 0) ?? [];
  const drivers = result?.rows.filter((r) => starts(r) && r.driver) ?? [];
  const over40 = !!result?.rows.some((r) => starts(r) && r.weeklyMinutes > 2400 && !r.readinessWeekMinutes);
  const count = (state: string) => result?.rows.filter((r) => r.state === state).length ?? 0;
  const terms = result?.rows.filter((r) => starts(r) && r.fixedTerm).length ?? 0;
  const done = result && !result.dryRun;
  // what holds for new people says nothing here
  const nobodyNew = !!result && count('exists') + count('back') > 0 && count('new') + count('error') === 0;
  // what 7/10 or 50 % come to depends on how long a full week is
  const ofFull = !done && rules.normalWeeklyMinutes !== 2400 && !!result?.rows.some((r) => starts(r) && r.ofFull);
  /** What may be full time here instead: a week of the list, and 40 hours where shares of it are meant. */
  const forty = result?.rows.filter((r) => starts(r) && r.fitsForty) ?? [];
  const fullWeeks = [...new Set([...longer.map((r) => r.weeklyMinutes), ...(ofFull ? [2400] : [])])].filter((m) => m <= 2400 && m > rules.normalWeeklyMinutes).sort((a, b) => a - b).slice(0, 3);
  // the ids come in the order of the new rows; who is back has had one all along
  const fresh = result?.rows.filter((r) => r.state === 'new') ?? [];
  const entered = (done && result.rows.flatMap((r) => ((id) => (id ? [{ ...r, id }] : []))(r.state === 'new' ? result.ids[fresh.indexOf(r)] : r.state === 'back' ? r.userId : undefined))) || [];
  const away = entered.flatMap((r) => (r.away ? [{ id: r.id, name: r.name, away: r.away }] : []));
  const made = entered.flatMap((r) => (r.times ? [{ id: r.id, name: r.account ?? r.name, times: r.times }] : []));
  // the next plan of people who are there: at once, or together with the new ones as soon as these are there too
  const timed = result && (done || count('new') + count('back') === 0) ? [...made, ...result.rows.flatMap((r) => (r.state === 'exists' && r.userId && r.times ? [{ id: r.userId, name: r.account ?? r.name, times: r.times, open: r.timesOpen }] : []))] : [];
  const apprentices = result?.rows.filter((r) => starts(r) && r.ageUnknown).map((r) => r.name) ?? [];
  const offered = papers.found.filter((i) => !Object.values(columns).includes(i));
  /** The first few jobs, as they stand in the list. */
  const kindsOf = (i: number) => {
    const all = [...new Map(jobNames((table?.rows ?? []).map((r) => r[i] ?? '')).flat().map((n) => [n.toLowerCase(), n] as const)).values()];
    return `${all.slice(0, 3).join(', ')}${all.length > 3 ? ' …' : ''}`;
  };
  const unused = table?.headers.filter((h, i) => !Object.values(columns).includes(i) && !offered.includes(i) && !(isWageColumn(h) && marginal.some((r) => r.monthMinutes)) && table.rows.some((r, k) => !skip.includes(k) && r[i]?.trim() && !isKind(r[i]))) ?? [];
  const found = FIELDS.filter(([f]) => columns[f] != null);
  // all the fields only where something is left to decide
  const unclear = !!table && (columns.name == null && (columns.firstName == null || columns.lastName == null));
  return (
    <div className="space-y-4">
      {!done && (
        <Card title="1. Liste einfügen">
          {plan ? (
            <p className="text-sm text-muted mb-3">Im Plan die Zeilen samt Überschriften markieren, kopieren und hier einfügen. Die Namen dürfen kurz sein, etwa „Anna“ oder „Huber“, solange klar ist, wer gemeint ist.{team ? '' : ' Wer noch fehlt, wird dabei angelegt.'} Alles kommt als Entwurf in den Dienstplan.</p>
          ) : (
            <p className="text-sm text-muted mb-3">In Excel die Zeilen samt Überschriften markieren, kopieren und hier einfügen, auch einen Wochenplan mit einer Spalte für jeden Tag, oder von Hand eine Person je Zeile schreiben: „Anna Huber, anna@mail.at, 20 Std“. Nötig ist nur der Name. Ohne E-Mail-Adresse schickst du nachher einen Link per WhatsApp, oder die Person stempelt am gemeinsamen Tablet. Personalnummer, Wochenstunden, Arbeitstage, Eintritt, Ende von Probezeit und Befristung, All-in, Urlaubstage, Startsaldo, Abteilung, Geburtsdatum, Kostensatz, Telefon, Sprache (z. B. Türkisch, für Einladung und App) und Ausweise oder Scheine mit Ablaufdatum werden erkannt, wenn es sie gibt.</p>
          )}
          <textarea className="input font-mono text-xs min-h-[7rem]" aria-label="Mitarbeiterliste" value={text} onChange={(e) => setText(e.target.value)} placeholder={plan ? 'Name\tMo\tDi\tMi\tDo\tFr\nAnna\t8-16\t8-16\tfrei\t12-20\tUrlaub' : 'Name\tE-Mail\tWochenstunden\tEintritt\nAnna Huber\tanna@firma.at\t38,5\t01.09.2020'} />
          <div className="mt-3 flex flex-col sm:flex-row sm:items-center gap-3">
            <button className="btn-primary" onClick={() => readText()} disabled={busy || !text.trim()}>
              {busy ? <Spinner /> : 'Vorschau'}
            </button>
            <label className="text-sm flex flex-col sm:flex-row sm:items-center gap-2 min-w-0">
              <span className="shrink-0">oder Datei (.xlsx, .csv)</span>
              <input
                type="file"
                accept=".xlsx,.csv"
                className="input pt-2 min-w-0"
                disabled={busy}
                onChange={(e) => {
                  file.current = e.target.files?.[0] ?? null;
                  readFile();
                }}
              />
            </label>
          </div>
        </Card>
      )}
      {error && (
        <p role="alert" className="text-sm rounded-lg px-3 py-2 bg-red-50 text-red-800">
          {error}
          {stale && table && !busy && (
            <button className="btn-ghost btn-sm underline ml-2" onClick={() => check(table, columns)}>
              Nochmals prüfen
            </button>
          )}
        </p>
      )}

      {ask && !done && <PlanCodes codes={ask} busy={busy} onSubmit={(codes) => (file.current ? readFile(source.sheet, codes) : readText(codes))} />}

      {table && !done && (
        <Card title="2. Spalten prüfen">
          {source.codes.length > 0 && (
            <p className="text-sm mb-3" data-testid="plan-codes-known">
              Kürzel im Plan: {source.codes.map((c) => `${c.code} = ${c.times.replace(/-/g, '–')}`).join(', ')}.{' '}
              <button
                type="button"
                className="underline"
                disabled={busy}
                onClick={() => {
                  setAsk(source.codes);
                  setTable(null);
                  setResult(null);
                }}
              >
                Ändern
              </button>
            </p>
          )}
          {source.sheets.length > 1 && (
            <div className="mb-3 max-w-sm">
              <Field label="Blatt der Datei" htmlFor="staff-sheet" hint="Jedes Blatt wird für sich übernommen.">
                <select id="staff-sheet" className="input" disabled={busy} value={source.sheet} onChange={(e) => readFile(Number(e.target.value))}>
                  {source.sheets.map((name, i) => (
                    <option key={i} value={i}>
                      {name}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {source.weeks.length > 0 && (
            <div className="mb-3 max-w-sm">
              <Field label="Woche im Plan" htmlFor="staff-plan-week" hint={`Der Plan hat ${source.weeks.length} Wochen. Hier siehst du eine davon, eintragen kannst du alle auf einmal.`}>
                <select id="staff-plan-week" className="input" disabled={busy || stale || !!done} value={source.at} onChange={(e) => showWeek(Number(e.target.value))}>
                  {source.weeks.map((w, i) => (
                    <option key={w.monday} value={i} disabled={w.empty}>
                      ab {fmtDate(w.monday)}
                      {w.empty ? ' (keine Zeiten)' : w.full ? '' : ' (nicht alle Tage)'}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
          )}
          {source.guessed && (
            <div className="mb-3 max-w-sm">
              <Field label="Der Plan beginnt in der Woche mit dem" htmlFor="staff-plan-from" hint="Im Plan steht nicht, für welche Wochen er gilt. Bitte prüfen.">
                <input id="staff-plan-from" type="date" className="input" disabled={busy || stale} value={source.weeks[0].monday} onChange={(e) => beginOn(e.target.value)} />
              </Field>
            </div>
          )}
          {source.joined.length > 0 && <p className="text-sm text-amber-900 bg-amber-50 rounded-lg p-2 mb-3 [overflow-wrap:anywhere]" data-testid="staff-joined">Zeilen ohne Namen zählen zur Person darüber: {source.joined.join(', ')}. Wenn das nicht stimmt, bitte den Namen in die Zeile schreiben.</p>}
          {source.above.length > 0 && !source.week && (
            <p className="text-sm text-muted mb-3 [overflow-wrap:anywhere]" data-testid="staff-above">
              Über den Überschriften steht: {source.above.map((l) => `„${l}“`).join(', ')}. Das wird nicht übernommen.
            </p>
          )}
          <details open={showColumns || unclear} onToggle={(e) => setShowColumns(e.currentTarget.open)} data-testid="staff-columns">
            <summary className="cursor-pointer text-sm py-1 [overflow-wrap:anywhere]">
              {found.length > 0 ? <>Erkannt: {found.map(([f, label]) => `${label.replace(' *', '')} aus „${table.headers[columns[f]!]}“`).join(', ')}.</> : 'Noch keine Spalte erkannt.'} <span className="underline">Ändern</span>
            </summary>
            <div className="grid grid-cols-2 lg:grid-cols-3 gap-3 mt-3">
              {FIELDS.filter(([f]) => !team || ['name', 'firstName', 'lastName', 'workDays'].includes(f)).map(([f, label]) => (
                <Field key={f} label={label} htmlFor={`col-${f}`}>
                  <select id={`col-${f}`} className="input" disabled={busy} value={columns[f] ?? ''} onChange={(e) => check(table, { ...columns, [f]: e.target.value === '' ? null : Number(e.target.value) })}>
                    <option value="">– nicht vorhanden –</option>
                    {table.headers.map((h, i) => (
                      <option key={i} value={i}>
                        {h}
                      </option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
          </details>
          {!team && offered.length > 0 && table && (
            <fieldset className="mt-4 text-sm" disabled={busy} data-testid="staff-papers">
              <legend className="label">Als Qualifikation übernehmen</legend>
              {offered.map((i) => (
                <label key={i} className="flex items-center gap-2 min-h-[2.75rem]">
                  <input type="checkbox" checked={papers.wanted.includes(i)} onChange={(e) => check(table, columns, days, skip, leftFromLastYear, e.target.checked ? [...papers.wanted, i] : papers.wanted.filter((x) => x !== i))} /> {isJob(table.headers[i]) ? `${table.headers[i]}: ${kindsOf(i)}` : paperName(table.headers[i])}
                </label>
              ))}
              <p className="text-xs text-muted">Der Dienstplan weiß dann, wer was darf, und eine Mindestbesetzung kann es verlangen. Vor dem Ablauf erinnert Fairhours rechtzeitig.</p>
            </fieldset>
          )}
          {!team && unused.length > 0 && (
            <p className="text-sm text-amber-800 mt-3 [overflow-wrap:anywhere]" data-testid="staff-unused">
              Nicht übernommen: {unused.map((h) => `„${h}“`).join(', ')}. Passt etwas davon zu einem Feld, {showColumns || unclear ? 'wähle es oben dort aus' : <button type="button" className="underline" onClick={() => setShowColumns(true)}>ordne es zu</button>}. Für den Rest gibt es hier kein Feld.
            </p>
          )}
          <fieldset className={nobodyNew || team ? 'hidden' : 'mt-4 text-sm'} disabled={busy}>
            <legend className="label">{columns.workDays == null ? 'Wann arbeiten diese Leute?' : 'Wo keine Arbeitstage stehen:'}</legend>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <label className="flex items-center gap-2 min-h-[2.75rem]">
                <input type="radio" name="days" checked={!days.byRoster} onChange={() => check(table, columns, { ...days, byRoster: false })} /> Jede Woche an diesen Tagen:
              </label>
              <div className="flex gap-1 flex-wrap" role="group" aria-label="Arbeitstage">
                {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                  <button type="button" key={d} aria-pressed={!days.byRoster && days.workDays.includes(d)} className={`btn btn-sm ${!days.byRoster && days.workDays.includes(d) ? 'btn-secondary' : 'btn-ghost border border-line'}`} onClick={() => setWorkDays(days.workDays.includes(d) ? days.workDays.filter((x) => x !== d) : [...days.workDays, d].sort())}>
                    {WEEKDAYS_SHORT[d - 1]}
                  </button>
                ))}
              </div>
            </div>
            {!days.byRoster && (
              <div className="max-w-md">
                <DayHoursFields id="staff-days" workDays={days.workDays} weeklyMinutes={usual.weeklyMinutes} value={texts} onChange={typeDays} />
                {texts && <p className="text-xs text-muted mt-1">Gilt für alle mit {weekly} pro Woche an diesen Tagen.</p>}
              </div>
            )}
            <label className="flex items-start gap-2 py-2">
              <input type="radio" name="days" className="mt-1" checked={days.byRoster} onChange={() => {
                setTexts(null);
                check(table, columns, { byRoster: true, workDays: usual.workDays, dayHours: null });
              }} />
              <span>
                An wechselnden Tagen, nach Dienstplan
                <span className="block text-xs text-muted">Die Soll-Zeit kommt dann aus dem veröffentlichten Dienstplan. In Wochen ohne Dienstplan zählt jede Stunde als Plus.</span>
              </span>
            </label>
            <p className="text-xs text-muted">Einzelne Personen kannst du später unter „Stammdaten“ ändern.</p>
          </fieldset>
          {!team && columns.vacationLeft != null && (
            <fieldset className="mt-4 text-sm" disabled={busy} data-testid="staff-left">
              <legend className="label">Ist im Resturlaub der Anspruch für {year} schon dabei?</legend>
              <label className="flex items-center gap-2 min-h-[2.75rem]">
                <input type="radio" name="left" checked={!leftFromLastYear} onChange={() => check(table, columns, days, skip, false)} /> Ja, so viele Tage sind {year} noch offen
              </label>
              <label className="flex items-center gap-2 min-h-[2.75rem]">
                <input type="radio" name="left" checked={leftFromLastYear} onChange={() => check(table, columns, days, skip, true)} /> Nein, das ist der Rest aus {year - 1}. Der Anspruch für {year} kommt dazu
              </label>
            </fieldset>
          )}
        </Card>
      )}

      {result && (
        <Card title={done ? 'Fertig' : '3. Vorschau'}>
          <p className="text-sm" data-testid="staff-summary" role="status" tabIndex={-1} ref={summary}>
            {count('new') + result.created > 0 || count('back') === 0 ? `${done ? `${people(result.created)} angelegt` : `${people(count('new'))} neu`}${count('back') > 0 ? ' · ' : ''}` : ''}
            {count('back') > 0 && `${people(count('back'))} ${done ? 'wieder eingetragen' : count('back') === 1 ? 'kommt wieder' : 'kommen wieder'}`}
            {count('exists') > 0 && ` · ${count('exists')} schon vorhanden`}
            {count('error') > 0 && <span className="text-amber-800"> · {count('error')} mit Problemen</span>}
            {count('skipped') > 0 && ` · ${count('skipped')} ${count('skipped') === 1 ? 'Zeile' : 'Zeilen'} weggelassen`}
            {result.invited > 0 && ` · ${result.invited} eingeladen`}
          </p>
          {result.notSent.length > 0 && <p className="text-sm text-red-700 mt-1">Einladung nicht gesendet an: {result.notSent.join(', ')}. Füge die Liste nochmals ein, um es erneut zu versuchen.</p>}
          {!done && !nobodyNew && !team && <p className="text-xs text-muted mt-1">Wo nichts steht, gelten {weekly} pro Woche und fünf Wochen Urlaub (sechs ab 25 Dienstjahren), der Eintritt bleibt offen. Das Zeitkonto beginnt {fromMonthStart ? 'am Ersten dieses Monats' : 'heute'} mit dem Startsaldo.{result.rows.some((r) => r.vacationLeft !== null) && ' Der Resturlaub gilt als Stand am Ersten dieses Monats, bei späterem Eintritt am Ersten des Eintrittsmonats.'}{building && ' Am Bau gibt es die sechste Woche schon nach 1.040 Wochen bei Baufirmen, auch bei anderen: Gib dann die Urlaubstage in der Liste an.'}{result.rows.some((r) => r.vacationInHours) && ' Urlaub in Stunden ist in Tage umgerechnet, jeder so lang wie ein Arbeitstag der Person.'} Vorhandene Personen und Zeilen mit Problemen bleiben unverändert.</p>}
          {!done && columns.weeklyHours == null && count('new') > 0 && result.rows.every((r) => r.state !== 'new' || r.usualHours) && (
            <p className="text-sm rounded-lg px-3 py-2 mt-2 bg-amber-50 text-amber-800" data-testid="staff-no-hours">
              In der Liste sind keine Wochenstunden erkannt: Alle bekommen {weekly}.{unused.length > 0 ? ' Stehen sie in einer Spalte, wähle sie oben bei „Wochenstunden“ aus.' : ' Bei einzelnen Personen kannst du sie danach unter „Stammdaten“ ändern.'}
            </p>
          )}
          {(longer.length > 0 || ofFull) && (
            <div className="text-sm rounded-lg px-3 py-2 mt-2 bg-amber-50 text-amber-900" data-testid="staff-longer">
              {ofFull && <p>Anteile wie 50 % oder 7/10 sind von {fmtH(rules.normalWeeklyMinutes)} gerechnet, der Vollzeit bei euch.{forty.length > 0 && ` Die Zeiten von ${forty.length > 3 ? `${forty.length} Personen` : forty.map((r) => r.name).join(', ')} passen aber zu 40:00 h Vollzeit.`}</p>}
              {longer.length > 0 && <p>
                {longer.length === 1 ? `${longer[0].name} hat` : `${longer.length} Personen haben`} mehr als {fmtH(rules.overtimeThresholdWeeklyMinutes)} pro Woche im Vertrag. So lange dauert bei euch die normale Woche, alles darüber zählt jede Woche als Überstunde.
              </p>}
              {fullWeeks.length > 0 && (
                <>
                  <div className="flex flex-wrap gap-2 mt-2">
                    {fullWeeks.map((m) => (
                      <button key={m} className="btn-secondary btn-sm" onClick={() => fullTime(m)} disabled={busy}>
                        {busy ? <Spinner /> : `Bei uns sind ${fmtNumber(m / 60)} Stunden Vollzeit`}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs mt-1">Gilt für den ganzen Betrieb und steht unter Einstellungen bei den Arbeitszeitregeln. Bleibt es bei {fmtH(rules.overtimeThresholdWeeklyMinutes)}, musst du nichts tun.{rules.defaultDayHours && ' Verschieden lange Tage, etwa einen kurzen Freitag, trägst du danach neu ein.'}</p>
                </>
              )}
            </div>
          )}
          {free.length > 0 && (
            <p className="text-sm rounded-lg px-3 py-2 mt-2 bg-amber-50 text-amber-900 [overflow-wrap:anywhere]" data-testid="staff-free">
              Freier Dienstvertrag oder Werkvertrag: {free.map((r) => r.name).join(', ')}. Mit so einem Vertrag gibt es keinen Urlaub nach dem Gesetz. Wo in der Liste nichts steht, {done ? 'sind' : 'werden'} 0 Urlaubstage und keine Wochenstunden eingetragen. Die Stunden zählen, wie sie sind: kein Zeitkonto, keine Mehrarbeit und keine Überstunden.
            </p>
          )}
          {marginal.length > 0 && (
            <p className="text-sm rounded-lg px-3 py-2 mt-2 bg-amber-50 text-amber-900 [overflow-wrap:anywhere]" data-testid="staff-marginal">
              {marginal.some((r) => r.monthMinutes) && (
                <span className="block">
                  Geringfügig beschäftigt, höchstens: {marginal.filter((r) => r.monthMinutes).map((r) => `${r.name} ${fmtH(r.monthMinutes!)}`).join(', ')} im Monat. Das geht sich mit dem Stundenlohn bis 551,10 € aus. Der Dienstplan warnt, bevor es mehr wird. {columns.hourlyCost == null && 'Der Lohn selbst wird nicht gespeichert.'}
                </span>
              )}
              {marginal.some((r) => !r.monthMinutes) && (
                <span className="block">
                  Geringfügig beschäftigt: {marginal.filter((r) => !r.monthMinutes).map((r) => r.name).join(', ')}. Trag {done ? 'jetzt' : 'danach'} unter „Stammdaten“ bei „Höchstens Stunden im Monat“ ein, wie viele Stunden sich mit dem Lohn ausgehen. Dann warnt der Dienstplan, bevor die Grenze überschritten ist.
                </span>
              )}
            </p>
          )}
          {!done && over40 && (
            <label className="flex items-start gap-2 text-sm mt-3" data-testid="staff-readiness">
              <input type="checkbox" className="mt-1" checked={readiness} onChange={(e) => setReadiness(e.target.checked)} />
              <span>
                Wer mehr als 40 Stunden im Vertrag hat, arbeitet zum großen Teil mit Arbeitsbereitschaft, zum Beispiel im Wachdienst. Überstunden beginnen dann erst nach 12 Stunden am Tag und 48 Stunden in der Woche.
                <span className="block text-xs text-muted">Das muss euer Kollektivvertrag erlauben (§ 5 AZG). Bei anderen Personen stellst du es danach unter „Stammdaten“ ein.</span>
              </span>
            </label>
          )}
          {!done && drivers.length > 0 && (
            <label className="flex items-start gap-2 text-sm mt-3" data-testid="staff-drivers">
              <input type="checkbox" className="mt-1" checked={drive} onChange={(e) => setDrive(e.target.checked)} />
              <span className="[overflow-wrap:anywhere]">
                {drivers.map((r) => r.name).join(', ')} {drivers.length === 1 ? 'lenkt' : 'lenken'} Fahrzeuge über 3,5 t oder Busse. Zwischen zwei Wochenruhen reichen dann dreimal 9 statt 11 Stunden Ruhezeit, und bei mehr als 9 Stunden Arbeit sind 45 Minuten Pause nötig.
                <span className="block text-xs text-muted">VO (EG) 561/2006 und § 13c AZG. Lenkzeiten prüft Fairhours nicht, die stehen am Tachografen. Später steht das unter „Stammdaten“.</span>
              </span>
            </label>
          )}
          {!done && most && (
            <fieldset className="text-sm rounded-lg px-3 py-2 mt-3 bg-amber-50 text-amber-900" disabled={busy} data-testid="staff-vacation">
              <legend className="sr-only">Wie sind die Urlaubstage in der Liste gezählt?</legend>
              <p>
                {most.name} arbeitet an {fmtNumber(most.said.perWeek)} Tagen in der Woche und hat in der Liste {fmtNumber(most.said.days)} Urlaubstage. Das wären {fmtNumber(Math.round((most.said.days / most.said.perWeek) * 10) / 10)} Wochen Urlaub. Wie sind die Tage in der Liste gezählt?{columns.vacationLeft != null && ' Gilt auch für den Resturlaub.'}
              </p>
              {([[5, 'Für alle auf fünf Tage in der Woche'], [6, 'In Werktagen, Montag bis Samstag'], ['own', 'In Arbeitstagen der Person']] as Array<[VacationBasis, string]>).map(([basis, text]) => (
                <label key={basis} className="flex items-center gap-2 min-h-[2.75rem]">
                  <input id={`staff-vacation-${basis}`} type="radio" name="vacation-basis" checked={vacationBasis === basis} onChange={() => check(table!, columns, days, skip, leftFromLastYear, papers.wanted, basis)} /> {text}: {most.name} bekommt {fmtNumber(onOwnDays(most.said.days, most.said.perWeek, basis))} Tage
                </label>
              ))}
            </fieldset>
          )}
          {!done && inTurn && (
            <fieldset className="text-sm mt-3" data-testid="staff-turn">
              <legend className="label">Manche arbeiten abwechselnd eine lange und eine kurze Woche. Welche ist diese?</legend>
              <div className="flex flex-wrap gap-x-4">
                <label className="flex items-center gap-2 min-h-[2.75rem]">
                  <input id="staff-long-week" type="radio" name="long-week" checked={longWeek === true} onChange={() => setLongWeek(true)} /> Die lange, der Freitag ist Arbeitstag
                </label>
                <label className="flex items-center gap-2 min-h-[2.75rem]">
                  <input type="radio" name="long-week" checked={longWeek === false} onChange={() => setLongWeek(false)} /> Die kurze, der Freitag ist frei
                </label>
              </div>
            </fieldset>
          )}
          {apprentices.length > 0 && (
            <p className="text-sm rounded-lg px-3 py-2 mt-2 bg-amber-50 text-amber-800 [overflow-wrap:anywhere]" data-testid="staff-age">
              {apprentices.join(', ')}: Geburtsdatum fehlt oder ist nicht lesbar. Nötig ist es nur bei Personen unter 18: Für sie gelten strengere Arbeitszeiten (KJBG), und Fairhours kann sie sonst nicht prüfen. Bitte in der Liste ergänzen (z. B. 24.03.2010) oder später unter „Stammdaten“ eintragen.
            </p>
          )}
          <div className="overflow-x-auto mt-3" ref={preview}>
            <table className="table text-sm min-w-[720px]">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Nr.</th>
                  <th className="text-right">Woche</th>
                  <th>Tage</th>
                  <th>Eintritt</th>
                  <th className="text-right">Urlaub</th>
                  <th className="text-right">Saldo</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr key={r.row} className={r.state === 'skipped' ? 'text-muted' : ''}>
                    <td>
                      <div className={r.state === 'skipped' ? '[overflow-wrap:anywhere]' : 'font-medium'}>{r.name || '–'}</div>
                      {r.state !== 'skipped' && <div className="text-xs text-muted">{r.account || r.email || (r.state === 'error' ? '–' : 'ohne E-Mail')}</div>}
                      {/* on a phone the other columns lie outside the picture */}
                      {starts(r) && <div className="text-xs sm:hidden">{fmtH(r.weeklyMinutes)}, {daysOf(r)}, {fmtNumber(r.vacationDays)} Tage Urlaub{r.vacationLeft !== null && `, ${fmtNumber(r.vacationLeft)} offen`}</div>}
                      {starts(r) && (r.left || r.department || r.everywhere || r.lead || r.leads || r.leadNote || r.birthDate || r.hourlyCost !== null || r.phone || r.phoneUnread || r.lang || r.langUnknown || r.probation || r.fixedTerm || r.allIn || r.casual || r.pause || r.away || r.qualifications || r.datesLeftOut) && <div className="text-xs text-muted">{[r.left && `ab ${fmtDate(r.startDate!)} wieder, war bis ${fmtDate(r.left)} da`, r.free && r.state === 'back' && 'freier Vertrag', r.department, r.everywhere && 'springt in allen Abteilungen ein', r.lead && `Vorgesetzte:r ${r.lead}`, r.leads && r.email && `wird Führungskraft für ${people(r.leads)}`, r.leadNote, r.probation && `Probezeit bis ${fmtDate(r.probation)}`, r.casual && 'fallweise beschäftigt', r.fixedTerm && `befristet bis ${fmtDate(r.fixedTerm)}`, r.allIn && 'All-in', r.pause && `mit rund ${r.pause} Min Pause an Tagen über 6 h`, r.away && `${describeAway(r.away)}${r.away.to ? ` bis ${fmtDate(r.away.to)}` : ''}${done ? '' : ' (nach dem Anlegen mit einem Klick einzutragen)'}`, ...(r.qualifications ?? []).map((q) => (q.until ? `${q.name} bis ${fmtDate(q.until)}` : q.name)), ...(r.datesLeftOut ?? []), r.hourlyCost !== null && `${fmtAmount(r.hourlyCost, 'eur')} je Stunde`, r.phone, r.phoneUnread && `Telefon „${r.phoneUnread}“ nicht lesbar, wird nicht übernommen`, r.lang && LANG_NAMES[r.lang], r.langUnknown && `Sprache „${r.langUnknown}“ keine der App-Sprachen, die Person wählt selbst`, r.birthDate && `unter 18, geboren ${fmtDate(r.birthDate)}`].filter(Boolean).join(' · ')}</div>}
                      {r.error && (
                        <div className="text-xs text-red-700" id={`fault-${r.row}`}>
                          Zeile {r.row}: {r.error}
                        </div>
                      )}
                      {!done && table && (
                        <div className="flex flex-wrap gap-2">
                          {r.faults?.filter((f) => columns[f] != null).map((f) => (
                            <label key={f} className="text-xs text-muted mt-1">
                              {labelOf(f)} ändern
                              <input disabled={saving} className="input btn-sm w-44 block" aria-invalid aria-describedby={`fault-${r.row}`} aria-label={`${labelOf(f)} in Zeile ${r.row}`} key={table.rows[r.row - 1][columns[f]!]} defaultValue={table.rows[r.row - 1][columns[f]!]} onBlur={(e) => correct(r.row, f, e.target.value)} onKeyDown={(e) => {
                                if (e.key !== 'Enter') return;
                                byEnter.current = e.currentTarget.value !== e.currentTarget.defaultValue;
                                e.currentTarget.blur();
                              }} maxLength={200} />
                            </label>
                          ))}
                          {r.state !== 'exists' && (
                            <button type="button" disabled={saving} className="text-xs underline self-end min-h-[2.75rem] sm:min-h-0" onClick={() => leaveOut(r.row, r.state !== 'skipped')} aria-label={`${r.name || `Zeile ${r.row}`} ${r.state !== 'skipped' ? 'weglassen' : team ? 'doch übernehmen' : 'doch anlegen'}`}>
                              {r.state !== 'skipped' ? 'weglassen' : team ? 'doch übernehmen' : 'doch anlegen'}
                            </button>
                          )}
                        </div>
                      )}
                    </td>
                    <td>{r.personnelNo ?? '–'}</td>
                    <td className="text-right tabular-nums">{starts(r) ? fmtH(r.weeklyMinutes) : '–'}</td>
                    <td className={r.state === 'exists' ? 'min-w-[9rem]' : 'whitespace-nowrap'}>{starts(r) ? daysOf(r) : r.state === 'exists' && (r.times || r.timesOpen) ? [r.times && describeTimes(r.times), r.timesOpen].filter(Boolean).join(', ') : '–'}</td>
                    <td className="tabular-nums">{starts(r) ? (r.startDate ? fmtDate(r.startDate) : 'offen') : '–'}</td>
                    <td className="text-right tabular-nums">{starts(r) ? fmtNumber(r.vacationDays) : '–'}
                      {r.vacationLeft !== null && r.state === 'new' && <div className="text-xs text-muted">{fmtNumber(r.vacationLeft)} offen</div>}
                    </td>
                    <td className="text-right tabular-nums">{starts(r) ? fmtH(r.openingBalanceMinutes, true) : '–'}</td>
                    <td>{r.state === 'error' ? <Badge tone="red">Problem</Badge> : r.state === 'exists' ? <Badge tone="gray">vorhanden</Badge> : r.state === 'skipped' ? <Badge tone="gray">weggelassen</Badge> : r.state === 'back' ? <Badge tone="blue">{done ? 'wieder da' : 'kommt wieder'}</Badge> : <Badge tone="green">{done ? 'angelegt' : 'neu'}</Badge>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {done && away.length > 0 && <ListedAbsences people={away} />}
          {timed.length > 0 && <ListedWeek key={JSON.stringify([timed, source.week])} people={timed} untimed={result.rows.filter((r) => r.state === 'exists' && !r.notPlanned && !r.times && r.timesOpen).map((r) => ({ name: r.account ?? r.name, open: r.timesOpen! }))} without={result.rows.filter((r) => r.notPlanned && r.times).map((r) => r.name)} week={source.week ?? plan} weeks={source.weeks.map((w, i) => ({ monday: w.monday, read: () => timesAt(i) }))} today={toISODate(new Date(), 'Europe/Vienna')} />}
          {done ? (
            <div className="mt-4 flex flex-wrap gap-2">
              <Link href="/admin/mitarbeiter" className="btn-primary">
                Zur Mitarbeiterliste
              </Link>
              {result.rows.some((r) => r.state === 'new' && !r.email) && (
                <>
                  <Link href="/admin/mitarbeiter?links=1" className="btn-secondary">
                    Zugang per WhatsApp schicken
                  </Link>
                  <Link href="/admin/stempeluhr" className="btn-secondary">
                    PINs fürs Tablet vergeben
                  </Link>
                </>
              )}
              {result.ids.length > 0 && (
                <button className="btn-ghost" onClick={undo} disabled={saving}>
                  Rückgängig machen
                </button>
              )}
              <button className="btn-ghost" onClick={another} disabled={saving}>
                {source.sheets.length > 1 ? `Weiter mit Blatt „${source.sheets[(source.sheet + 1) % source.sheets.length]}“` : 'Weitere Liste einfügen'}
              </button>
            </div>
          ) : (
            <div className="mt-4 space-y-3">
              {count('back') > 0 && <p className="text-sm rounded-lg px-3 py-2 bg-blue-50 text-blue-900" data-testid="staff-back">
                {people(count('back'))} {count('back') === 1 ? 'war' : 'waren'} schon einmal bei euch und {count('back') === 1 ? 'beginnt' : 'beginnen'} mit dem neuen Eintritt wieder. Was in der Liste steht, gilt ab dann. Was dort nicht steht, bleibt wie im letzten Vertrag. Urlaub und Zeitkonto beginnen bei null, die Monate davor bleiben erhalten. Ist jemand anderer mit demselben Namen gemeint, lass die Zeile weg.
              </p>}
              {count('new') > 0 && midMonth && <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={fromMonthStart} onChange={(e) => setFromMonthStart(e.target.checked)} />
                <span>
                  Das Zeitkonto schon am Ersten dieses Monats beginnen
                  <span className="block text-xs text-muted">Für einen vollständigen ersten Monat. Die Tage bis heute fehlen dann, bis sie eingetragen sind.</span>
                </span>
              </label>}
              {terms > 0 && <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={leaveAtTerm} onChange={(e) => setLeaveAtTerm(e.target.checked)} />
                <span>
                  Bei Befristeten gleich den Austritt eintragen ({people(terms)})
                  <span className="block text-xs text-muted">Passt für Saisonkräfte und Erntehelfer: Der Urlaub wird dann nur für die Dauer der Befristung gerechnet.</span>
                </span>
              </label>}
              {result.invitable > 0 && <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={invite} onChange={(e) => setInvite(e.target.checked)} />
                <span>
                  Einladung gleich per E-Mail senden ({people(result.invitable)})
                  <span className="block text-xs text-muted">Ohne Haken bekommt niemand eine Mail. Du kannst später unter „Mitarbeiter“ alle auf einmal einladen.</span>
                </span>
              </label>}
              {!team && !(timed.length > 0 && count('new') + count('back') === 0 && result.invitable === 0) && <button className="btn-primary" onClick={save} disabled={busy || stale || (count('new') + count('back') === 0 && !(invite && result.invitable > 0))}>
                {busy ? <Spinner /> : count('new') > 0 ? `${people(count('new'))} anlegen${count('back') > 0 ? `, ${count('back')} wieder eintragen` : ''}` : count('back') > 0 ? `${people(count('back'))} wieder eintragen` : 'Einladen'}
              </button>}
            </div>
          )}
        </Card>
      )}
    </div>
  );
}

export const StaffImport = whileOpen(StaffImportOpen);
