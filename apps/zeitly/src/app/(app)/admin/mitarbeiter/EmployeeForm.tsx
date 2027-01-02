'use client';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { DayHoursFields, dayHoursProblem } from '@/components/DayHoursFields';
import { TwoWeeksFields, turnProblem } from '@/components/TwoWeeksFields';
import { HoursInput } from '@/components/HourInputs';
import { ROLE_LABELS, WEEKDAYS_SHORT } from '@/lib/format';
import { averagingWeek } from '@/domain/averaging';
import { AVERAGING, AVERAGING_HINT, averagingMinutes, beyondText, beyondWeek, READINESS_WEEK, changeFrom, currentSince, replacedBy, describeContract, sameContract, vacationFor, weekDaysOf, withVacationDays } from '@/domain/contract';
import { dayTexts, fitsWeek, readDays, usualDayHours, type DayHours, type DayTexts } from '@/domain/day-hours';
import { readTurn, turnTexts, type TurnTexts } from '@/domain/two-weeks';
import { isYouth } from '@/domain/youth';
import { leadOf, PROBATIONS, probationEnd, type Probation } from '@/domain/contract-dates';
import { formatHoursInput, parseHours } from '@/domain/hours';
import { PHONE_HINT, readPhone } from '@/domain/phone';
import { addDays, formatMinutes, toISODate } from '@/domain/time';
import { fmtDate } from '@/lib/format';
import { LANG_NAMES, LANGS } from '@/i18n/core';
import type { Employment, OrgRules, Role } from '@/domain/types';

export interface EmployeeFormValue {
  id?: string;
  email: string;
  name: string;
  role: Role;
  personnelNo: string;
  phone: string;
  managerId: string;
  departmentId: string;
  /** Empty while nobody has chosen one. */
  lang: string;
  active: boolean;
  employment: Employment;
}

/** Whether people of a role usually record their time; the default for new ones. */
const clocks = (role: string) => role !== 'owner' && role !== 'payroll';

/** What is sent of a person. */
const personOf = (v: EmployeeFormValue) => ({ email: v.email.trim() || null, name: v.name, role: v.role, personnelNo: v.personnelNo.trim() || null, managerId: v.managerId || null, departmentId: v.departmentId || null, lang: v.lang || null, phone: v.phone || null });
const contractOf = (e: Employment) => ({ ...e, earlier: withVacationDays(e.earlier, e.vacationDaysPerYear), startDate: e.startDate || null, endDate: e.endDate || null, trackingStart: e.trackingStart || null, maxMonthMinutes: e.maxMonthMinutes || null });
const asText = (o: object) => JSON.stringify(Object.entries(o).filter(([, x]) => x !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
/** Only what is different now: a form that was open for long must not take back what somebody else changed meanwhile. */
const changedOnly = <T extends object>(now: T, was: T): Partial<T> => Object.fromEntries(Object.entries(now).filter(([k, x]) => x !== was[k as keyof T])) as Partial<T>;

/** For somebody new only what every contract has; the rest is one tap away. Of somebody who is there, everything is to be seen. */
function More({ fresh, what, children }: { fresh: boolean; what: string; children: ReactNode }) {
  const box = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    // the browser refuses a value in here without a word while it cannot show the field
    const el = box.current;
    const show = () => void (el!.open = true);
    el?.addEventListener('invalid', show, true);
    return () => el?.removeEventListener('invalid', show, true);
  }, []);
  if (!fresh) return <>{children}</>;
  return (
    <details ref={box} className="sm:col-span-2">
      <summary className="cursor-pointer text-sm font-medium py-2">
        Weitere Angaben <span className="font-normal text-muted">({what})</span>
      </summary>
      <div className="grid sm:grid-cols-2 gap-3 mt-2">{children}</div>
    </details>
  );
}

const PROBATION_TEXT: Record<Probation, string> = { '14d': '14 Tage', '1m': 'ein Monat', '3m': 'Lehre: drei Monate' };

const hoursOf = (e: Employment) => ({ weekly: formatHoursInput(e.weeklyMinutes), balance: formatHoursInput(e.openingBalanceMinutes), month: e.maxMonthMinutes ? formatHoursInput(e.maxMonthMinutes) : '', ready: formatHoursInput(e.readinessWeekMinutes ?? READINESS_WEEK), averaging: formatHoursInput(e.averagingWeekMinutes ?? AVERAGING.usual) });

export function EmployeeForm({ initial, version: opened, managers, departments, isOwner, selfId, usual, questionnaire = true, settlesOvertime = false, paysHolidays = false, rules }: { initial: EmployeeFormValue; /** of the contract, see contractVersion */ version?: string; managers: Array<{ id: string; name: string }>; departments: Array<{ id: string; name: string }>; isOwner: boolean; selfId: string; /** the usual week of the company, for new people */ usual?: { weeklyMinutes: number; workDays: number[]; dayHours?: DayHours | null }; /** personnel questionnaire available */ questionnaire?: boolean; /** the company settles overtime every month */ settlesOvertime?: boolean; /** and pays work on public holidays */ paysHolidays?: boolean; rules: OrgRules }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [saved, setSaved] = useState(initial.employment);
  const [version, setVersion] = useState(opened);
  const [savedPerson, setSavedPerson] = useState({ ...personOf(initial), active: initial.active });
  // another card of the page changed the contract, such as a last day taken from the fixed term
  useEffect(() => {
    if (opened === version) return;
    setV(initial);
    setSaved(initial.employment);
    setSavedPerson({ ...personOf(initial), active: initial.active });
    setVersion(opened);
    // what was typed belongs to the contract before
    setValid({ mode: null, date: '' });
    setOwnVacation(false);
    setHours(hoursOf(initial.employment));
    setDays({ texts: dayTexts(initial.employment.dailyPattern), own: !!initial.id });
    setTurn(initial.employment.weeks ? turnTexts(initial.employment.weeks) : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opened]);
  const [sendInvite, setSendInvite] = useState(true);
  const [sendOnboarding, setSendOnboarding] = useState(questionnaire);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const emp = v.employment;
  // the questionnaire is for employees, not for the tax adviser
  const asks = questionnaire && v.role !== 'payroll';
  const setEmp = (patch: Partial<Employment>) => setV({ ...v, employment: { ...emp, ...patch } });
  /** From when a changed contract applies: a day, or 'always' for a correction. */
  const [valid, setValid] = useState<{ mode: 'from' | 'always' | null; date: string }>({ mode: null, date: '' });
  const today = toISODate(new Date(), 'Europe/Vienna');
  const [probation, setProbation] = useState<Probation | ''>('1m');
  const [fixedTerm, setFixedTerm] = useState('');
  /** Typed by hand; until then the vacation follows the number of working days. */
  const [ownVacation, setOwnVacation] = useState(false);
  const [hours, setHours] = useState(hoursOf(emp));

  /** Hours of each day as typed; null while all are equally long. For somebody new they follow the week until they are touched. */
  const [days, setDays] = useState<{ texts: DayTexts | null; own: boolean }>({ texts: dayTexts(emp.dailyPattern), own: !!v.id });
  const follow = (weeklyMinutes: number | null, workDays: number[]) => !days.own && usual && setDays({ texts: dayTexts(usualDayHours({ defaultDayHours: usual.dayHours }, { weeklyMinutes: weeklyMinutes ?? 0, workDays })), own: false });
  const byRoster = emp.targetMode === 'plan';
  const averages = !!averagingWeek(emp);
  /** Two weeks in turn as typed; hours, days and vacation follow them. */
  const [turn, setTurn] = useState<TurnTexts | null>(emp.weeks ? turnTexts(emp.weeks) : null);
  const vacationOf = (t: Pick<Employment, 'workDays' | 'weeks'>) => (ownVacation || !t.workDays.length ? {} : { vacationDaysPerYear: vacationFor(saved.vacationDaysPerYear, weekDaysOf(saved), weekDaysOf(t)) });
  function changeTurn(texts: TurnTexts | null) {
    setTurn(texts);
    setDays({ texts: null, own: true });
    const read = texts && readTurn(texts);
    if (read && !read.weeks) return;
    const t = read ? { workDays: read.workDays, weeks: read.weeks! } : { workDays: emp.workDays, weeks: undefined };
    setEmp({ ...t, ...vacationOf(t) });
    if (read) setHours({ ...hours, weekly: formatHoursInput(read.weeklyMinutes) });
  }
  /** Hours of the days that were stored and that nobody touched, whether they make up the week or not. */
  const untouched = (weeklyMinutes: number) => !!v.id && !!saved.dailyPattern && weeklyMinutes === saved.weeklyMinutes && emp.targetMode === saved.targetMode && JSON.stringify([emp.workDays, days.texts]) === JSON.stringify([saved.workDays, dayTexts(saved.dailyPattern)]);
  const patternNow = (weeklyMinutes: number): DayHours | undefined => {
    if (untouched(weeklyMinutes)) return saved.dailyPattern;
    const read = days.texts && !byRoster ? readDays(emp.workDays, days.texts).hours : null;
    return read && fitsWeek(emp.workDays, weeklyMinutes, read) ? read : undefined;
  };
  const weekNow = parseHours(hours.weekly) ?? emp.weeklyMinutes;
  const typed: Employment = { ...emp, weeklyMinutes: weekNow, dailyPattern: patternNow(weekNow) };

  const since = currentSince(emp);
  const asksFrom = !!v.id && emp.recordsTime !== false && !sameContract(saved, typed);
  // an account that has not begun yet has no past to keep: then the new contract applies from its start, if nothing else is chosen
  const begins = emp.trackingStart || emp.startDate || '';
  const mode = valid.mode ?? (begins >= today ? 'always' : null);
  const removed = (saved.earlier?.length ?? 0) !== (emp.earlier?.length ?? 0);
  const replaced = mode === 'from' && valid.date ? replacedBy(saved, valid.date) : [];

  function refuse(id: string, text: string) {
    setMsg({ ok: false, text });
    const field = document.getElementById(id);
    const more = field?.closest('details');
    if (more) more.open = true;
    field?.focus();
  }

  /** Without a last day the target would go on after somebody left, and the last payslip would show missing hours. */
  function setActive(active: boolean) {
    const today = toISODate(new Date(), 'Europe/Vienna');
    const endDate = active ? (emp.endDate && emp.endDate <= today ? null : emp.endDate) : emp.endDate || today;
    setV({ ...v, active, employment: { ...emp, endDate } });
  }

  /** Switched on for somebody who had none, the account starts today: the time before was not recorded. */
  function setRecordsTime(recordsTime: boolean) {
    setEmp({ recordsTime, ...(recordsTime && v.id && saved.recordsTime === false ? { trackingStart: toISODate(new Date(), 'Europe/Vienna') } : {}) });
  }

  /** Contract data also changes the past of the account: say by how much before it is saved. */
  async function balanceChangeWanted(id: string, employment: object): Promise<boolean> {
    const res = await fetch('/api/admin/users/preview', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, employment }) }).catch(() => null);
    const d = res?.ok ? ((await res.json().catch(() => null)) as { before: number; after: number; waiting: string[] } | null) : null;
    if (!d) return true; // saving itself reports a missing connection or a wrong value
    const text = [];
    if (d.before !== d.after) text.push(`Das Zeitkonto von ${v.name} (Stand gestern) ändert sich von ${formatMinutes(d.before, { sign: true })} h auf ${formatMinutes(d.after, { sign: true })} h.`);
    if (d.waiting.length) text.push(`Diese Monate zählen erst nach ihrer Freigabe, weil ein späterer Monat schon freigegeben ist: ${d.waiting.slice(0, 6).join(', ')}${d.waiting.length > 6 ? ` und ${d.waiting.length - 6} weitere` : ''}.`);
    return !text.length || confirm(`${text.join('\n\n')}\n\nSo speichern?`);
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const phone = v.phone.trim() ? readPhone(v.phone) : '';
    if (phone === null) return refuse('e-phone', `Nicht gespeichert: ${PHONE_HINT}`);
    const weeklyMinutes = parseHours(hours.weekly);
    if (weeklyMinutes === null || weeklyMinutes > 3600) return refuse('e-wh', 'Nicht gespeichert: Bitte bei „Wochenstunden laut Vertrag“ eine Zahl von 0 bis 60 angeben, z. B. 38,5.');
    const openingBalanceMinutes = parseHours(hours.balance, { signed: true });
    if (openingBalanceMinutes === null || Math.abs(openingBalanceMinutes) > 60000) return refuse('e-ob', 'Nicht gespeichert: Bitte beim Startsaldo Stunden angeben, z. B. 12,5 oder -3. Ohne Übertrag 0.');
    const maxMonthMinutes = hours.month.trim() ? parseHours(hours.month) : null;
    if (hours.month.trim() && (maxMonthMinutes === null || maxMonthMinutes < 60 || maxMonthMinutes > 18000)) return refuse('e-month', 'Nicht gespeichert: Bitte bei „Höchstens Stunden im Monat“ eine Zahl von 1 bis 300 angeben oder das Feld leeren.');
    if (v.active && emp.endDate && emp.startDate && emp.endDate < emp.startDate) return refuse('e-end', `Nicht gespeichert: Der Austritt liegt vor dem Eintritt am ${fmtDate(emp.startDate)}. Bei einem Wiedereintritt das Eintrittsdatum lassen, wie es war, und unten „Kommt wieder ab“ verwenden.`);
    const readyMinutes = emp.readinessWeekMinutes ? parseHours(hours.ready) : null;
    if (emp.readinessWeekMinutes && (readyMinutes === null || readyMinutes < 2400 || readyMinutes > 3600)) return refuse('e-ready', 'Nicht gespeichert: Bitte bei „Überstunden in der Woche erst nach“ eine Zahl von 40 bis 60 angeben, z. B. 48.');
    if (averages && !averagingMinutes(hours.averaging)) return refuse('e-averaging', 'Nicht gespeichert: Bitte bei „Normale Woche bis“ eine Zahl von 38 bis 50 angeben, z. B. 45.');
    const wrongDays = byRoster || emp.recordsTime === false || untouched(weeklyMinutes) ? null : turn ? turnProblem('e-turn', turn) : dayHoursProblem('e-days', emp.workDays, weeklyMinutes, days.texts);
    if (wrongDays) return refuse(wrongDays.field, `Nicht gespeichert: ${wrongDays.text}`);
    let contract: Employment = { ...emp, averagingWeekMinutes: averages ? emp.averagingWeekMinutes : undefined, weeklyMinutes, dailyPattern: patternNow(weeklyMinutes), earlier: withVacationDays(emp.earlier, saved.vacationDaysPerYear) };
    if (asksFrom) {
      if (!mode || (mode === 'from' && !valid.date)) return refuse(mode ? 'e-from' : 'e-from-day', 'Nicht gespeichert: Bitte angeben, ab wann der neue Vertrag gilt.');
      if (mode === 'from') {
        if (!!emp.freelance !== !!saved.freelance) return refuse('e-from', `Nicht gespeichert: Ein ${emp.freelance ? 'freier Vertrag' : 'Dienstverhältnis'} beginnt neu. Trag bitte den Austritt zum Monatsletzten ein und unten „Kommt wieder ab“ den Ersten danach, dann bleibt alles davor, wie es war.`);
        if (removed) return refuse('e-from', 'Nicht gespeichert: Du hast auch einen früheren Vertrag entfernt. Bitte lade die Seite neu und mache beides nacheinander, sonst ist unklar, was für die Zeit davor gilt.');
        if (valid.date > '2100-01-01' || valid.date < (emp.startDate || '2000-01-01')) return refuse('e-from', `Nicht gespeichert: Bitte prüfe den Tag, ab dem der neue Vertrag gilt${emp.startDate ? `. Er liegt vor dem Eintritt am ${fmtDate(emp.startDate)} oder ist kein sinnvolles Datum` : ''}.`);
        contract = changeFrom(saved, contract, valid.date);
      }
    }
    if (freshHire && fixedTerm && fixedTerm < emp.startDate!) return refuse('e-term', `Nicht gespeichert: Das Ende der Befristung liegt vor dem Eintritt am ${fmtDate(emp.startDate!)}.`);
    setBusy(true);
    setMsg(null);
    const employment = { ...contractOf(contract), openingBalanceMinutes, maxMonthMinutes };
    const newContract = !v.id || asText(employment) !== asText(contractOf(saved));
    if (v.id && newContract && !(await balanceChangeWanted(v.id, employment))) return setBusy(false);
    const person = { ...personOf({ ...v, phone }), active: v.active };
    const { active: _active, ...added } = person;
    const dates = [...(probationDue ? [{ kind: 'probation', due: probationDue }] : []), ...(freshHire && fixedTerm ? [{ kind: 'fixed_term', due: fixedTerm }] : [])];
    const body = v.id
      ? { id: v.id, ...changedOnly(person, savedPerson), ...(newContract && { employment, version }) }
      : { ...added, employment, sendInvite, sendOnboarding, ...(dates.length && { dates }) };
    const res = await fetch('/api/admin/users', { method: v.id ? 'PATCH' : 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    if (!res) {
      setBusy(false);
      return setMsg({ ok: false, text: 'Nicht gespeichert: Keine Verbindung zum Server.' });
    }
    const d = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setMsg({ ok: false, text: d.error || 'Fehler' });
    setHours({ ...hours, weekly: formatHoursInput(weeklyMinutes), balance: formatHoursInput(openingBalanceMinutes), month: maxMonthMinutes ? formatHoursInput(maxMonthMinutes) : '' });
    // that of an adult is not stored, so the field must not look as if it were
    const birthDate: string | null = d.user?.employment?.birthDate ?? null;
    const dropped = !!contract.birthDate && !birthDate;
    contract = { ...contract, openingBalanceMinutes, maxMonthMinutes, birthDate };
    setV({ ...v, phone, employment: contract });
    setSaved(contract);
    // whatever else was sent leaves the contract as it was opened, also if somebody has changed it since
    if (newContract) setVersion(d.version);
    setSavedPerson(person);
    setValid({ mode: null, date: '' });
    setMsg({ ok: true, text: v.id ? 'Gespeichert.' : 'Angelegt' + (sendInvite && v.email.trim() ? ' und Einladung gesendet.' : '.') + (dropped ? ' Das Geburtsdatum nicht: Es wird nur für Personen gebraucht, die unter 18 im Betrieb sind oder waren.' : '') });
    // whoever gives payroll access comes from the export and goes on there
    if (!v.id) router.push(v.role === 'payroll' ? `/admin/export?zugang=${d.user.id}` : `/admin/mitarbeiter/${d.user.id}`);
    router.refresh();
  }

  // also for people who record no time: they have vacation, too
  const vacationField = (
    <Field label="Urlaubsanspruch (Arbeitstage/Jahr)" htmlFor="e-vac" hint={!ownVacation && emp.vacationDaysPerYear !== saved.vacationDaysPerYear ? `An ${String(weekDaysOf(emp)).replace('.', ',')} Arbeitstage pro Woche angepasst.` : undefined}>
      <input id="e-vac" type="number" step="0.5" className="input" value={emp.vacationDaysPerYear} onChange={(e) => {
        setOwnVacation(true);
        setEmp({ vacationDaysPerYear: Number(e.target.value) });
      }} />
    </Field>
  );
  /** Entered a few days late: the hours since the first day count as well. Whoever started long ago begins today, unless somebody says otherwise. */
  const startOn = (startDate: string | undefined) => {
    const usual = (d: string | null | undefined) => (d && d < today && d >= addDays(today, -31) ? d : today);
    setEmp({ startDate, ...(!v.id && emp.trackingStart === usual(emp.startDate) && { trackingStart: usual(startDate) }) });
  };
  const startField = (
    <Field label="Eintritt" htmlFor="e-start" hint={v.id ? undefined : `Der erste Tag im Betrieb, auch wenn er Jahre zurückliegt. Dann fragt das Urlaubskonto nach dem offenen Urlaub.${emp.startDate && emp.trackingStart && emp.startDate < emp.trackingStart ? ` Zeiten zählen ab ${fmtDate(emp.trackingStart)}, ändern kannst du das unter „Weitere Angaben“.` : ''}`}>
      <input id="e-start" type="date" className="input" value={emp.startDate ?? ''} onChange={(e) => startOn(e.target.value || undefined)} />
    </Field>
  );
  /** Somebody who has just begun or is about to: when does the trial period end, and is there a fixed term? */
  const freshHire = !v.id && v.role !== 'payroll' && !!emp.startDate && emp.startDate >= addDays(today, -92);
  const ends = PROBATIONS.map((p) => ({ p, due: freshHire ? probationEnd(emp.startDate!, p) : '' })).filter((x) => x.due >= today);
  const probationDue = ends.find((x) => x.p === probation)?.due;
  const remindsFrom = (due: string | undefined, lead: number) =>
    due && (emp.endDate && emp.endDate <= due ? `Mit dem Austritt am ${fmtDate(emp.endDate)} ist das schon entschieden, es kommt keine Erinnerung.` : addDays(due, -lead) > today ? `Fairhours erinnert dich am ${fmtDate(addDays(due, -lead))}.` : 'Steht dann gleich auf der Startseite.');
  const termFields = freshHire && (
    <>
      {ends.length > 0 && (
        <Field label="Probezeit" htmlFor="e-probation" hint={probationDue && `${remindsFrom(probationDue, leadOf('probation', probation || null))}${probation === '3m' ? ' Mit geblockter Berufsschule in dieser Zeit zählen die ersten sechs Wochen im Betrieb: Trag das Ende dann später bei der Person ein.' : ''}`}>
          <select id="e-probation" className="input" value={probationDue ? probation : ''} onChange={(e) => setProbation(e.target.value as Probation | '')}>
            <option value="">keine, oder nicht erinnern</option>
            {ends.map(({ p, due }) => (
              <option key={p} value={p}>
                {PROBATION_TEXT[p]}, bis {fmtDate(due)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Field label="Befristet bis (optional)" htmlFor="e-term" hint={remindsFrom(fixedTerm, leadOf('fixed_term'))}>
        <input id="e-term" type="date" className="input" min={today} value={fixedTerm} onChange={(e) => setFixedTerm(e.target.value)} />
      </Field>
    </>
  );
  /** Where others lead a team, somebody new without a name here would be seen by none of them. */
  const choosesBoss = !v.id && managers.length > 1;
  const boss = (
    <Field label="Vorgesetzte:r" htmlFor="e-mgr">
      <select id="e-mgr" className="input" value={v.managerId} onChange={(e) => setV({ ...v, managerId: e.target.value })}>
        <option value="">– keine Zuordnung –</option>
        {managers
          .filter((m) => m.id !== v.id)
          .map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
      </select>
    </Field>
  );
  const endField = (
    <Field label="Austritt (optional)" htmlFor="e-end" hint="Letzter Arbeitstag. Offener Urlaub und Zeitkonto dazu stehen dann im Reiter „Urlaub“ und im Export. Auch die Person sieht ab dann nur mehr den Urlaub bis zu diesem Tag.">
      <input id="e-end" type="date" className="input" value={emp.endDate ?? ''} onChange={(e) => setEmp({ endDate: e.target.value || null })} />
    </Field>
  );

  return (
    <form onSubmit={submit} className="space-y-6">
      <section className="card p-4 sm:p-5">
        <h2 className="font-semibold mb-3">Person</h2>
        <div className="grid sm:grid-cols-2 gap-3">
          <Field label="Name" htmlFor="e-name">
            <input id="e-name" className="input" value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} required />
          </Field>
          <Field label="E-Mail-Adresse (Login)" htmlFor="e-email" hint={v.role === 'employee' ? 'Leer lassen, wenn du sie nicht kennst: Die Person kann sie über einen Link selbst eintragen oder am gemeinsamen Tablet stempeln.' : undefined}>
            <input id="e-email" type="email" className="input" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} required={v.role !== 'employee'} />
          </Field>
          <Field label="Rolle" htmlFor="e-role" hint={`Mitarbeiter sehen nur eigene Zeiten. Vorgesetzte ihr Team. Lohnverrechnung nur Exporte.${v.id && v.role === 'payroll' && initial.role !== 'payroll' ? ' Eingetragene Termine im Vertrag werden mit dem Wechsel gelöscht.' : ''}`}>
            <select id="e-role" className="input" value={v.role} onChange={(e) => setV({ ...v, role: e.target.value as Role, employment: v.id || clocks(v.role) === clocks(e.target.value) ? emp : { ...emp, recordsTime: clocks(e.target.value) } })} disabled={v.id === selfId}>
              {(Object.keys(ROLE_LABELS) as Role[]).filter((r) => r !== 'owner' || isOwner || v.role === 'owner').map((r) => (
                <option key={r} value={r}>
                  {ROLE_LABELS[r]}
                </option>
              ))}
            </select>
          </Field>
          {choosesBoss && boss}
          {departments.length > 0 && (
            <Field label="Abteilung" htmlFor="e-dept">
              <select id="e-dept" className="input" value={v.departmentId} onChange={(e) => setV({ ...v, departmentId: e.target.value })}>
                <option value="">– keine Zuordnung –</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
              <label className="flex items-start gap-2 text-sm mt-2">
                <input type="checkbox" className="mt-1" checked={!!emp.anyDepartment} onChange={(e) => setEmp({ anyDepartment: e.target.checked })} />
                <span>Springt in allen Abteilungen ein. Offene Schichten jeder Abteilung können dann automatisch an diese Person gehen.</span>
              </label>
            </Field>
          )}
          {v.id && v.id !== selfId && (
            <Field label="Status">
              <label className="flex items-center gap-2 h-11 text-sm">
                <input type="checkbox" checked={v.active} onChange={(e) => setActive(e.target.checked)} /> aktiv (deaktivierte Konten können sich nicht anmelden; Daten bleiben erhalten{!v.active && emp.endDate ? `; Soll und Zeitkonto enden mit dem Austritt am ${fmtDate(emp.endDate)}` : ''})
              </label>
            </Field>
          )}
          <More fresh={!v.id} what={`Telefon, Personalnummer, ${choosesBoss ? '' : 'Vorgesetzte:r, '}Sprache`}>
            <Field label="Telefon (optional)" htmlFor="e-phone" hint="Zum Anrufen, etwa wenn Ersatz gesucht wird. Kolleg:innen sehen die Nummer nicht. Die Person kann sie im Profil selbst ändern.">
              <input id="e-phone" type="tel" className="input" maxLength={40} value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} />
            </Field>
            <Field label="Personalnummer" htmlFor="e-pn" hint="Für den Lohn-Export">
              <input id="e-pn" className="input" value={v.personnelNo} onChange={(e) => setV({ ...v, personnelNo: e.target.value })} />
            </Field>
            {!choosesBoss && boss}
            <Field label="Sprache der App" htmlFor="e-lang" hint="Für die App und die E-Mails an die Person, auch schon für die Einladung. Sie kann die Sprache im Profil ändern.">
              <select id="e-lang" className="input" value={v.lang} onChange={(e) => setV({ ...v, lang: e.target.value })}>
                <option value="">– noch nicht gewählt –</option>
                {LANGS.map((l) => (
                  <option key={l} value={l}>
                    {LANG_NAMES[l]}
                  </option>
                ))}
              </select>
            </Field>
          </More>
        </div>
      </section>

      {v.role !== 'payroll' && (
        <section className="card p-4 sm:p-5">
          <h2 className="font-semibold mb-3">Arbeitszeitmodell</h2>
          <label className="flex items-center gap-2 text-sm mb-3">
            <input type="checkbox" checked={emp.recordsTime !== false} onChange={(e) => setRecordsTime(e.target.checked)} /> Erfasst Arbeitszeit (sonst kein Soll, kein Zeitkonto, nicht in Teamlisten und Exporten)
          </label>
          {emp.recordsTime === false && (
            <div className="grid sm:grid-cols-2 gap-3">
              {vacationField}
              {startField}
              {termFields}
              {endField}
            </div>
          )}
          <div className={emp.recordsTime === false ? 'hidden' : 'grid sm:grid-cols-2 gap-3'}>
            {!!emp.earlier?.length && (
              <div className="sm:col-span-2 rounded-lg border border-line p-3 text-sm" data-testid="earlier-contracts">
                <div className="font-medium mb-1">Frühere Verträge</div>
                <ul className="space-y-1">
                  {emp.earlier.map((e, i) => (
                    <li key={e.until} className="flex flex-wrap items-center justify-between gap-x-3">
                      <span>
                        bis {fmtDate(e.until)}: {describeContract(e, emp)}
                      </span>
                      <button type="button" className="btn-ghost btn-sm" aria-label={`Vertrag bis ${fmtDate(e.until)} entfernen`} onClick={() => setEmp({ earlier: emp.earlier!.filter((_, j) => j !== i) })}>
                        Entfernen
                      </button>
                    </li>
                  ))}
                </ul>
                <p className="text-muted mt-1">Die Angaben darunter gelten ab {fmtDate(since!)}. Wird ein Eintrag entfernt, gilt für seine Zeit der nächste Vertrag.</p>
              </div>
            )}
            <Field label="Wochenstunden laut Vertrag" htmlFor="e-wh">
              {turn ? (
                <p id="e-wh" className="py-2">{formatMinutes(weekNow)} h im Schnitt</p>
              ) : (
                <HoursInput id="e-wh" value={hours.weekly} onChange={(weekly) => {
                  setHours({ ...hours, weekly });
                  follow(parseHours(weekly), emp.workDays);
                }} />
              )}
              {beyondWeek(typed, rules) > 0 && (
                <p className="text-xs text-amber-800 mt-1" data-testid="beyond-week">
                  {beyondText(typed, rules)} Ist bei euch Vollzeit 40 Stunden, ändere es unter Einstellungen bei den Arbeitszeitregeln.
                </p>
              )}
            </Field>
            <div className={turn ? 'sm:col-span-2' : undefined}>
            <Field label="Arbeitstage">
              {!turn && <div className="flex gap-1 flex-wrap">
                {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                  <button type="button" key={d} className={`btn btn-sm ${emp.workDays.includes(d) ? 'btn-secondary' : 'btn-ghost border border-line'}`} aria-pressed={emp.workDays.includes(d)} onClick={() => {
                    const workDays = emp.workDays.includes(d) ? emp.workDays.filter((x) => x !== d) : [...emp.workDays, d].sort();
                    setEmp({ workDays, ...vacationOf({ workDays }) });
                    follow(parseHours(hours.weekly), workDays);
                  }}>
                    {WEEKDAYS_SHORT[d - 1]}
                  </button>
                ))}
              </div>}
              {!byRoster && !turn && <DayHoursFields id="e-days" workDays={emp.workDays} weeklyMinutes={parseHours(hours.weekly)} value={days.texts} onChange={(texts) => setDays({ texts, own: true })} />}
              {!byRoster && <TwoWeeksFields id="e-turn" workDays={emp.workDays} weeklyMinutes={parseHours(hours.weekly)} day={(mode === 'from' && valid.date) || today} value={turn} onChange={changeTurn} />}
            </Field>
            </div>
            {emp.recordsTime !== false && vacationField}
            {emp.recordsTime !== false && startField}
            {emp.recordsTime !== false && termFields}
            <More fresh={!v.id} what="Zeiterfassung ab, geringfügig, fallweise, Startsaldo, Gleitzeit, All-in, Kostensatz, Alter unter 18, Austritt">
              <Field label="Erfassungsart" htmlFor="e-rm" hint="„Nur Dauer“ nur bei weitgehend selbstbestimmter Arbeitszeit/Arbeitsort (§ 26 Abs 3 AZG).">
                <select id="e-rm" className="input" value={emp.recordMode} onChange={(e) => setEmp({ recordMode: e.target.value as Employment['recordMode'] })}>
                  <option value="full">Beginn, Ende, Pausen</option>
                  <option value="duration_only">Nur Dauer der Tagesarbeitszeit</option>
                </select>
              </Field>
              <Field label="Kostensatz je Stunde (EUR)" htmlFor="e-cost" hint="Inklusive Lohnnebenkosten. Grundlage für die Personalkosten im Dienstplan und unter „Kosten“, nur für Admin und Inhaber sichtbar.">
                <input id="e-cost" type="number" step="0.01" min="0" className="input" value={emp.hourlyCost ?? ''} onChange={(e) => setEmp({ hourlyCost: e.target.value === '' ? null : Number(e.target.value) })} placeholder="z. B. 28,50" />
              </Field>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={!!emp.helper} onChange={(e) => setEmp({ helper: e.target.checked })} />
                <span>
                  Kunden zahlen den Satz für Lehrlinge und Hilfskräfte
                  <span className="block text-xs text-muted">Gilt bei Projekten, die dafür einen eigenen Stundensatz haben.</span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={!!emp.casual} onChange={(e) => setEmp({ casual: e.target.checked })} />
                <span>
                  Fallweise beschäftigt
                  <span className="block text-xs text-muted">Tageweise und jedes Mal kürzer als eine Woche. Die Teamseite zeigt dann, welche Tage bei der ÖGK noch anzumelden sind.</span>
                </span>
              </label>
              <label className="flex items-start gap-2 text-sm">
                <input type="checkbox" className="mt-1" checked={!!emp.freelance} onChange={(e) => setEmp({ freelance: e.target.checked })} />
                <span>
                  Freier Dienstvertrag oder Werkvertrag
                  <span className="block text-xs text-muted">Die Stunden zählen, wie sie sind: kein Soll, kein Zeitkonto, keine Mehrarbeit und keine Überstunden. Urlaub gibt es nur, soweit er oben eingetragen ist. Wird die Person später angestellt oder umgekehrt, trag Austritt und neuen Eintritt ein.</span>
                  {!!v.id && !!emp.freelance !== !!saved.freelance && <span className="block text-xs text-amber-800">Gilt für alle Monate, die noch nicht freigegeben sind. Nur ändern, wenn die Angabe von Anfang an falsch war.</span>}
                </span>
              </label>
              <Field label="Höchstens Stunden im Monat" htmlFor="e-month" hint="Für geringfügig Beschäftigte, die nach Stunden bezahlt werden: 551,10 € im Monat (2027) geteilt durch den Bruttolohn je Stunde. Dienstplan und Ersatzsuche warnen, bevor es mehr wird. Leer: keine Grenze.">
                <HoursInput id="e-month" value={hours.month} onChange={(month) => setHours({ ...hours, month })} />
              </Field>
              <Field label="Zeiterfassung ab" htmlFor="e-track" hint={emp.trackingStart ? 'Ab diesem Tag zählt das Zeitkonto. Der Startsaldo ist der Stand am Morgen dieses Tages.' : 'Leer: Das Zeitkonto zählt ab dem Eintritt.'}>
                <input id="e-track" type="date" className="input" value={emp.trackingStart ?? ''} onChange={(e) => setEmp({ trackingStart: e.target.value || null })} />
              </Field>
              {emp.recordsTime !== false && endField}
              <div>
                <Field label="Geburtsdatum (nur unter 18)" htmlFor="e-birth" hint={emp.birthDate && !isYouth(emp, new Date().toISOString().slice(0, 10)) ? 'War die Person unter 18 im Betrieb, lass das Datum stehen: Das Verzeichnis der Jugendlichen braucht es noch zwei Jahre. Sonst wird es ab 18 nicht gespeichert.' : 'Bis zum 18. Geburtstag gelten dann die Grenzen des KJBG. Tage in der Berufsschule trägst du im Monat der Person als Abwesenheit „Fortbildung“ ein, mit Von, Bis und dem Wochentag auch für das ganze Semester. Sie zählen in der Woche mit.'}>
                  <input id="e-birth" type="date" className="input" value={emp.birthDate ?? ''} onChange={(e) => setEmp({ birthDate: e.target.value || null })} />
                </Field>
                {isYouth(emp, new Date().toISOString().slice(0, 10)) && (
                  <label className="flex items-start gap-2 text-sm mt-2">
                    <input type="checkbox" className="mt-1" checked={!!emp.bakerApprentice} onChange={(e) => setEmp({ bakerApprentice: e.target.checked })} />
                    <span>
                      Lehre als Bäcker:in
                      <span className="block text-xs text-muted">Ab 15 ist Arbeit ab 4:00 Uhr erlaubt, wenn sie der Ausbildung dient (KJBG § 17 Abs 5). Gilt nicht für andere Lehrberufe, etwa im Verkauf.</span>
                    </span>
                  </label>
                )}
              </div>
              <Field label="Zeitkonto-Startsaldo (Stunden)" htmlFor="e-ob" hint="Übertrag aus dem bisherigen System, z. B. 12,5 oder -3">
                <HoursInput id="e-ob" signed value={hours.balance} onChange={(balance) => setHours({ ...hours, balance })} />
              </Field>
              {emp.recordsTime !== false && settlesOvertime && (
                <Field label="Überstunden dieser Person" htmlFor="e-overtime" hint="Gilt auch für Mehrarbeit und für Monate, die noch nicht freigegeben sind.">
                  <select id="e-overtime" className="input" value={emp.overtimeRule ?? ''} onChange={(e) => setEmp({ overtimeRule: (e.target.value || null) as Employment['overtimeRule'] })}>
                    <option value="">{emp.allIn ? 'Mit All-in abgegolten' : 'Wie im Betrieb'}</option>
                    <option value="pay">Auszahlen</option>
                    <option value="time">Als Zeit gutschreiben</option>
                  </select>
                </Field>
              )}
              {emp.recordsTime !== false && paysHolidays && (
                <Field label="Arbeit an Feiertagen" htmlFor="e-holiday" hint="Zeitausgleich statt Geld braucht eine Vereinbarung mit der Person (§ 7 Abs 6 ARG).">
                  <select id="e-holiday" className="input" value={emp.holidayRule ?? ''} onChange={(e) => setEmp({ holidayRule: (e.target.value || null) as Employment['holidayRule'] })}>
                    <option value="">{emp.allIn ? 'All-in: am Zeitkonto gutschreiben' : 'Wie im Betrieb: auszahlen'}</option>
                    <option value="pay">Auszahlen</option>
                    <option value="time">Am Zeitkonto gutschreiben</option>
                  </select>
                </Field>
              )}
              <div className="space-y-2 text-sm pt-6">
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={emp.gleitzeit} onChange={(e) => setEmp({ gleitzeit: e.target.checked })} /> Gleitzeitvereinbarung (§ 4b AZG, Normalarbeitszeit bis 10 h)
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!emp.readinessWeekMinutes} onChange={(e) => { setHours({ ...hours, ready: formatHoursInput(READINESS_WEEK) }); setEmp({ readinessWeekMinutes: e.target.checked ? READINESS_WEEK : undefined }); }} /> Viel Arbeitsbereitschaft, z. B. im Wachdienst (§ 5 AZG, Normalarbeitszeit bis 12 h)
                </label>
                {!!emp.readinessWeekMinutes && (
                  <Field label="Überstunden in der Woche erst nach (Stunden)" htmlFor="e-ready" hint="Steht im Kollektivvertrag, oft 48. Möglich sind 40 bis 60.">
                    <HoursInput id="e-ready" value={hours.ready} onChange={(ready) => {
                      setHours({ ...hours, ready });
                      const minutes = parseHours(ready);
                      if (minutes && minutes >= 2400 && minutes <= 3600) setEmp({ readinessWeekMinutes: minutes });
                    }} />
                  </Field>
                )}
                {!emp.gleitzeit && !emp.readinessWeekMinutes && (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={averages} onChange={(e) => { setHours({ ...hours, averaging: formatHoursInput(AVERAGING.usual) }); setEmp({ averagingWeekMinutes: e.target.checked ? AVERAGING.usual : undefined }); }} /> Durchrechnung: lange und kurze Wochen gleichen sich aus, z. B. in der Saison (§ 4 AZG)
                  </label>
                )}
                {averages && (
                  <Field label="Normale Woche bis (Stunden)" htmlFor="e-averaging" hint={AVERAGING_HINT}>
                    <HoursInput id="e-averaging" value={hours.averaging} onChange={(averaging) => {
                      setHours({ ...hours, averaging });
                      const minutes = averagingMinutes(averaging);
                      if (minutes) setEmp({ averagingWeekMinutes: minutes });
                    }} />
                  </Field>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={emp.allIn} onChange={(e) => setEmp({ allIn: e.target.checked })} /> All-in / Überstundenpauschale (ÜSt werden ausgewiesen, aber nicht zur Auszahlung gemeldet)
                </label>
                {v.id && emp.allIn && (
                  <p className="text-sm">
                    <a className="underline" href="/admin/all-in">
                      Prüfen, ob das Gehalt die Überstunden deckt
                    </a>
                  </p>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!emp.teleworkAgreement} onChange={(e) => setEmp({ teleworkAgreement: e.target.checked })} /> Schriftliche Telearbeitsvereinbarung liegt vor (§ 2h AVRAG)
                </label>
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!emp.euDriver} onChange={(e) => setEmp({ euDriver: e.target.checked || undefined })} /> Lenkt Fahrzeuge über 3,5 t oder Busse: Ruhezeit und Pausen wie im Straßenverkehr (VO (EG) 561/2006, § 13c AZG)
                </label>
                {(rules.freeSaturday || emp.everySaturday) && (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={!!emp.everySaturday} onChange={(e) => setEmp({ everySaturday: e.target.checked })} /> Hat schriftlich auf den freien Samstag nach einem Samstag mit Arbeit nach 13 Uhr verzichtet (Kollektivvertrag Handel)
                  </label>
                )}
                <label className="flex items-center gap-2">
                  <input type="checkbox" checked={!!emp.azgExempt} onChange={(e) => setEmp({ azgExempt: e.target.checked })} /> Vom AZG ausgenommen (leitende Angestellte, § 1 Abs 2 Z 8) – keine Grenzwertprüfung
                </label>
                <div className="pt-2 border-t border-line mt-2">
                  <div className="font-medium mb-1">Dienstplan</div>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={emp.targetMode === 'plan'} onChange={(e) => {
                      // a roster has its own weeks
                      if (e.target.checked) setTurn(null);
                      setEmp({ targetMode: e.target.checked ? 'plan' : 'contract', ...(e.target.checked && { weeks: undefined, ...vacationOf({ workDays: emp.workDays }) }) });
                    }} /> Soll-Zeit aus veröffentlichtem Dienstplan (statt Vertragsmuster) – für Teilzeit mit wechselnden Tagen
                  </label>
                  <label className="flex items-center gap-2 mt-1">
                    <input type="checkbox" checked={!!emp.autoAdoptPlan} onChange={(e) => setEmp({ autoAdoptPlan: e.target.checked })} /> Geplante Schichten nachts automatisch als Ist übernehmen, wenn nichts gebucht wurde (Negativzeiterfassung; Korrektur durch MA bleibt möglich)
                  </label>
                </div>
              </div>
            </More>
          </div>
        </section>
      )}

      {asksFrom && (
        <fieldset className="card p-4 sm:p-5 text-sm" aria-labelledby="contract-from" data-testid="contract-from">
          <h2 id="contract-from" className="font-semibold mb-1">Ab wann gilt der neue Vertrag?</h2>
          <p className="text-muted mb-2">
            Bisher: {describeContract(saved, emp)}. Neu: {describeContract(typed, saved)}.
          </p>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <label className="flex items-center gap-2 min-h-[2.75rem]">
              <input id="e-from-day" type="radio" name="valid" checked={mode === 'from'} onChange={() => setValid({ ...valid, mode: 'from' })} /> Ab diesem Tag, vorher bleibt alles wie bisher:
            </label>
            <input id="e-from" type="date" aria-label="Neuer Vertrag gilt ab" className="input !w-auto" value={valid.date} onChange={(e) => setValid({ mode: 'from', date: e.target.value })} />
          </div>
          {replaced.length > 0 && <p className="text-amber-800">Dadurch entfällt der bisherige Vertrag ab {replaced.map((d) => fmtDate(d)).join(' und ab ')}.</p>}
          <label className="flex items-center gap-2 min-h-[2.75rem]">
            <input type="radio" name="valid" checked={mode === 'always'} onChange={() => setValid({ mode: 'always', date: '' })} />{' '}
            {begins >= today ? `Von Beginn an: Das Zeitkonto startet erst am ${fmtDate(begins)}` : `Korrektur: Die bisherige Angabe war falsch${since ? `, auch für die Zeit seit ${fmtDate(since)}` : ' (gilt auch rückwirkend)'}`}
          </label>
          {(weekDaysOf(emp) !== weekDaysOf(saved) || emp.vacationDaysPerYear !== saved.vacationDaysPerYear) && (
            <p className="mt-1 text-amber-800">
              {weekDaysOf(emp) !== weekDaysOf(saved)
                ? 'Die Zahl der Arbeitstage ändert sich, bitte prüfe auch den Urlaubsanspruch. Den neuen Anspruch zählt das Urlaubskonto ab dem nächsten 1. Jänner. Was am Tag des Wechsels offen ist, rechnet Fairhours dann im Reiter „Urlaub“ um, du musst es nur bestätigen.'
                : 'Für das Urlaubskonto zählt der Vertrag am 1. Jänner. Bei einem Wechsel während des Jahres trage den Unterschied im Urlaubskonto der Person als Korrektur ein.'}
            </p>
          )}
          <p className="mt-1 text-muted">Freigegebene Monate ändern sich in keinem Fall.</p>
        </fieldset>
      )}

      {!v.id && !!v.email.trim() && (
        <div className="space-y-1 text-sm">
          {asks && <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={sendOnboarding} onChange={(e) => setSendOnboarding(e.target.checked)} />
            <span>
              <strong>Onboarding-Fragebogen senden</strong> (empfohlen): Die Person ergänzt Stammdaten für ÖGK-Anmeldung und Lohnverrechnung selbst – per Foto von Ausweis/e-card/Meldezettel, Spracheingabe, Dokumenten-Upload. Nach dem Absenden erhält sie automatisch ihren Zugang zur Zeiterfassung.
            </span>
          </label>}
          {!(asks && sendOnboarding) && (
            <label className="flex items-center gap-2">
              <input type="checkbox" checked={sendInvite} onChange={(e) => setSendInvite(e.target.checked)} /> {asks ? 'Nur Einladungs-E-Mail' : 'Einladung per E-Mail'} mit Login-Anleitung senden
            </label>
          )}
        </div>
      )}
      {msg && <p data-testid="form-message" role={msg.ok ? 'status' : 'alert'} className={`text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</p>}
      <button className="btn-primary" disabled={busy}>
        {busy ? <Spinner /> : v.id ? 'Speichern' : 'Anlegen'}
      </button>
    </form>
  );
}
