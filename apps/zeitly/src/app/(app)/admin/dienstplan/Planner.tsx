'use client';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import { BadgeCheck, PhoneCall, Copy, CopyPlus, Euro, FolderKanban, ListChecks, Plus, Printer, Send, Trash2, Users, X } from 'lucide-react';
import { Badge, Field, SeverityBadge, Spinner } from '@/components/ui';
import { availabilityFor, availabilityOn, type Availability } from '@/domain/availability';
import { AvailabilityEditor } from '@/components/AvailabilityEditor';
import { Sheet } from '@/components/Sheet';
import { FillShifts, leftText, type FillResult } from './FillShifts';
import { ChangeShifts, type ShiftChange } from './ChangeShifts';
import { Replacement } from './Replacement';
import { Staffing, staffedPlace } from './Staffing';
import { saysPlace } from '@/domain/places';
import { ABSENCE_LABELS, availabilityText, fmtDate, fmtH, lacksText, placeLabel, WEEKDAYS_SHORT, fmtEuro, fmtNumber, partOfDay } from '@/lib/format';
import Link from 'next/link';
import { absenceOn, budgetPercent, openShiftCost, summarizeLaborPlan, type AbsenceLike } from '@/domain/budget';
import { parseEuro } from '@/domain/costs';
import { addDays, isoWeekday, isoWeekKey } from '@/domain/time';
import { PlaceSelect, usePlaces } from '@/components/places';
import type { EntryLocation } from '@/domain/types';
import { lacking, type Held, type Qualification } from '@/domain/qualifications';
import type { Guest } from '@/lib/guests';
import type { UnderPlanned } from '@/lib/under-planned';
import type { OpenShift } from '@/lib/replacement';
import { openForGap, peopleText, shiftsForGap, shiftsForGaps, type StaffingGap, type StaffingRule } from '@/domain/staffing';
import { useAfterTrial } from '@/components/after-trial';

interface Shift {
  id: string;
  userId: string;
  /** the department it counts for */
  departmentId: string | null;
  date: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  projectId: string | null;
  note: string | null;
  /** ids of the qualifications it takes */
  needs: string[];
  status: 'draft' | 'published';
  /** draft of a shift that employees still see as it was published */
  changed: boolean;
  adopted: boolean;
  /** what surcharges add, as minutes at the normal rate */
  extra?: number;
}
/** A shift employees still see here although it was taken out or moved since. */
interface Outdated extends Omit<Shift, 'departmentId' | 'status' | 'changed' | 'adopted'> {
  removed: boolean;
}
interface Template {
  id: string;
  name: string;
  start: string;
  end: string;
  breakMinutes: number;
  location: EntryLocation;
  color: string | null;
  needs: string[];
  projectId: string | null;
  /** more work on the same day after a longer pause */
  second: Part | null;
}
interface Part {
  start: string;
  end: string;
  breakMinutes: number;
  /** left out: as in the first part */
  location?: EntryLocation;
  projectId?: string | null;
}
type Project = { id: string; code: string; name: string; color: string | null };
interface Props {
  monday: string;
  /** Public holidays and free days of the company in this week. */
  holidays: Record<string, { name: string; statutory: boolean }>;
  days: string[];
  today: string;
  /** departments with people in this plan; budgets only for admin/owner */
  departments: Array<{ id: string; name: string; weeklyBudget: number | null }>;
  /** only this one is shown */
  department: string | null;
  users: Array<{ id: string; name: string; departmentId: string | null; weeklyMinutes: number; targetMode: string; youth: boolean; casual: boolean }>;
  shifts: Shift[];
  /** nobody has these yet */
  open: Array<OpenShift & { extra?: number }>;
  outdated: Outdated[];
  /** changes employees do not know yet */
  drafts: number;
  /** There is something to put on paper for this department. */
  printable: boolean;
  projects: Project[];
  /** by id, also of projects that are closed by now */
  projectNames: Record<string, string>;
  templates: Template[];
  qualifications: Qualification[];
  /** who has which, until when */
  held: Held;
  prevWeekCount: number;
  absences: AbsenceLike[];
  /** when people can or cannot work, by person */
  availability: Record<string, Availability[]>;
  /** who is on call in this week: the hours, by person and day */
  duties: Record<string, string>;
  /** where somebody was planned last, by person */
  usual: Record<string, EntryLocation>;
  /** shifts that people of other teams work for a department of this manager */
  guests: Guest[];
  /** how many people it takes at least, and where this week has fewer from today on */
  staffing: StaffingRule[];
  gaps: StaffingGap[];
  /** departments that can be chosen for it, also without people in this plan */
  staffed: Array<{ id: string; name: string }>;
  /** opens the search for a replacement of this shift, e.g. from a mail */
  replace: string | null;
  /** may say that the company works at weekends, which the check does not expect yet */
  canAllowWeekend: boolean;
  /** the same for the rules for under-18s in hotels and restaurants */
  canAllowYouth: boolean;
  /** A hotel or restaurant that has not said yet who works split shifts in kitchen and service. */
  askSplit: boolean;
  /** amounts are only shown to admin/owner */
  canSeeCost: boolean;
  costs: Record<string, number | null>;
  budgetWeekly: number | null;
  /** budgets of the departments together; counts while the company has none of its own */
  departmentsBudget: number | null;
}

const EVERY: Record<number, string> = { 1: 'jede Woche', 2: 'jede zweite Woche', 3: 'jede dritte Woche', 4: 'jede vierte Woche' };

const shortOf = (list: UnderPlanned[], most = 12) => `${list.slice(0, most).map((u) => `${u.name} ${fmtH(u.planned)} von ${fmtH(u.target)}`).join(', ')}${list.length > most ? ` und ${list.length - most} weitere` : ''}`;
/** Shifts left out because the person's month is closed already. */
const foreignHint = (n?: number) => (n ? ` ${n} ausgelassen, weil ein anderes Team beteiligt ist. Das kann ein Admin veröffentlichen.` : '');
const lockedHint = (n?: number) => (n ? ` ${n} ausgelassen, weil der Monat schon freigegeben ist.` : '');

function net(s: { start: string; end: string; breakMinutes: number }): number {
  const [sh, sm] = s.start.split(':').map(Number);
  const [eh, em] = s.end.split(':').map(Number);
  let g = eh * 60 + em - (sh * 60 + sm);
  if (g <= 0) g += 1440;
  return Math.max(0, g - s.breakMinutes);
}

/** Which qualifications a shift or a template takes. */
function Needs({ all, value, onChange }: { all: Qualification[]; value: string[]; onChange: (needs: string[]) => void }) {
  if (!all.length) return null;
  return (
    <Field label="Braucht">
      <div className="flex flex-wrap gap-1">
        {all.map((q) => {
          const on = value.includes(q.id);
          return (
            <button key={q.id} type="button" aria-pressed={on} onClick={() => onChange(on ? value.filter((x) => x !== q.id) : [...value, q.id])} className={clsx('btn-sm rounded-lg border [overflow-wrap:anywhere]', on ? 'bg-brand text-brand-fg border-brand' : 'border-line bg-white')}>
              {q.name}
            </button>
          );
        })}
      </div>
    </Field>
  );
}

/** The later part of a day with a break of hours. */
function ProjectSelect({ id, projects, value, onChange }: { id: string; projects: Project[]; value: string | null; onChange: (id: string | null) => void }) {
  return (
    <select id={id} className="input" value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">–</option>
      {projects.map((p) => (
        <option key={p.id} value={p.id}>
          {p.code}
          {p.name !== p.code && ` · ${p.name}`}
        </option>
      ))}
    </select>
  );
}

function SecondPart({ id, value, first, projects, onChange }: { id: string; value: Part | null | undefined; /** what it starts with */ first: { location: EntryLocation; projectId: string | null }; projects: Project[]; onChange: (part: Part | null) => void }) {
  // the button that was pressed goes away, so the focus goes on by hand
  const next = useRef(false);
  const goOn = (el: HTMLElement | null) => {
    if (el && next.current) el.focus();
    if (el) next.current = false;
  };
  const show = (part: Part | null) => {
    next.current = true;
    onChange(part);
  };
  if (!value)
    return (
      <button type="button" ref={goOn} className="btn-ghost btn-sm border border-line" onClick={() => show({ start: '17:00', end: '21:00', breakMinutes: 0 })}>
        <Plus className="w-4 h-4" /> Geteilter Dienst
      </button>
    );
  return (
    <fieldset className="space-y-2">
      <legend className="flex w-full items-center justify-between text-sm font-medium">
        Zweiter Teil am selben Tag
        <button type="button" className="btn-ghost btn-sm" onClick={() => show(null)} aria-label="Zweiten Teil entfernen">
          <X className="w-4 h-4" />
        </button>
      </legend>
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        <Field label="Beginn" htmlFor={`${id}-start`}>
          <input id={`${id}-start`} ref={goOn} type="time" className="input" value={value.start} onChange={(e) => onChange({ ...value, start: e.target.value })} />
        </Field>
        <Field label="Ende" htmlFor={`${id}-end`}>
          <input id={`${id}-end`} type="time" className="input" value={value.end} onChange={(e) => onChange({ ...value, end: e.target.value })} />
        </Field>
        <Field label="Pause (min)" htmlFor={`${id}-break`}>
          <input id={`${id}-break`} type="number" min={0} className="input" value={value.breakMinutes} onChange={(e) => onChange({ ...value, breakMinutes: Number(e.target.value) })} />
        </Field>
        <Field label="Ort" htmlFor={`${id}-place`}>
          <PlaceSelect id={`${id}-place`} value={value.location ?? first.location} onChange={(location) => onChange({ ...value, location })} />
        </Field>
        {projects.length > 0 && (
          <div className="max-sm:col-span-2">
            <Field label="Projekt" htmlFor={`${id}-project`}>
              <ProjectSelect id={`${id}-project`} projects={projects} value={value.projectId === undefined ? first.projectId : value.projectId} onChange={(projectId) => onChange({ ...value, projectId })} />
            </Field>
          </div>
        )}
      </div>
    </fieldset>
  );
}
const gotMail = (n: number | undefined) => (n ? `${n === 1 ? 'Eine E-Mail ist' : `${n} E-Mails sind`} unterwegs.` : '');
const partTimes = (p: Part | null | undefined) => (p ? ` und ${p.start}–${p.end}` : '');

type Editing = Partial<Shift> & { removed?: boolean; /** only for a new shift */ second?: Part | null; /** of a shift without a person */ departmentId?: string | null; /** '' while a new number is typed */ count?: number | ''; /** more days of the week for a new shift */ also?: string[]; /** more people for a new shift */ people?: string[]; /** somebody has chosen what it needs; otherwise it stays as it is, also when it was changed elsewhere */ needsChosen?: boolean };

const PICKED = 'ring-2 ring-brand';

/** So many without a shift still have a row of their own. */
const MANY_IDLE = 5;

/** On its own, so that a plan for hundreds of people is not drawn again with every key pressed in a window above it. */
const PeopleRows = memo(function PeopleRows({ users, days, today, shownDay, shifts, outdated, absences, availability, duties, qualifications, held, totals, whole, here, costs, picked, where, edit, add, showWishes, pick, closed }: Pick<Props, 'users' | 'days' | 'today' | 'shifts' | 'outdated' | 'absences' | 'availability' | 'duties' | 'qualifications' | 'held'> & {
  shownDay: number;
  /** the project, and the place unless it is the usual one of a project */
  where: (x: Pick<Shift, 'location' | 'projectId'>) => string;
  /** hours of the department that is shown */
  totals: Record<string, number>;
  /** with those for other departments, against the contract */
  whole: Record<string, number>;
  /** a shift that counts for the department that is shown */
  here: (x: Shift) => boolean;
  /** null: not for this person to see */
  costs: ReturnType<typeof summarizeLaborPlan>['perUser'] | null;
  /** shifts chosen for a change together; null while nobody is choosing */
  picked: Set<string> | null;
  edit: (shift: Editing) => void;
  add: (date: string, userId: string) => void;
  showWishes: (userId: string) => void;
  closed: boolean; pick: (ids: string[]) => void;
}) {
  const byPerson = new Map<string, Shift[]>();
  for (const x of shifts) byPerson.set(x.userId, [...(byPerson.get(x.userId) ?? []), x]);
  const [everybody, setEverybody] = useState(false);
  // a caterer has dozens who come when needed: those with nothing in this week are only names
  const idle = users.filter((u) => !u.weeklyMinutes && !byPerson.has(u.id) && !outdated.some((x) => x.userId === u.id) && !days.some((d) => duties[`${u.id} ${d}`] || absenceOn(absences, u.id, d) || availabilityOn(availability[u.id] ?? [], d).length));
  const folded = idle.length > MANY_IDLE;
  const shown = folded && !everybody ? users.filter((u) => !idle.includes(u)) : users;
  return (
    <>
      {shown.map((u) => (
        <tr key={u.id}>
          <td className="[overflow-wrap:anywhere] hyphens-auto">
            <button className="font-medium text-left hover:underline" onClick={() => (picked ? pick((byPerson.get(u.id) ?? []).filter(here).map((x) => x.id)) : showWishes(u.id))} title={picked ? 'Alle Schichten dieser Person wählen' : 'Verfügbarkeit ansehen und eintragen'}>
              {u.name}
            </button>
            <div className="text-xs text-muted">
              {u.casual ? 'fallweise' : u.weeklyMinutes ? `Vertrag ${fmtH(u.weeklyMinutes)}${u.targetMode === 'plan' ? ' · Soll aus Plan' : ''}` : 'kommt nach Bedarf'}{u.youth ? ' · unter 18' : ''}
            </div>
          </td>
          {days.map((d, i) => {
            const cell = (byPerson.get(u.id) ?? []).filter((s) => s.date === d);
            const abs = absenceOn(absences, u.id, d);
            const wishes = availabilityOn(availability[u.id] ?? [], d);
            const blocked = cell.some((x) => availabilityFor(availability[u.id] ?? [], x).no.length > 0);
            const old = outdated.filter((s) => s.userId === u.id && s.date === d);
            return (
              <td key={d} className={clsx('align-top !p-1', d < today && 'bg-gray-50/60', abs && 'bg-sky-50/70', i !== shownDay && 'max-sm:hidden')}>
                <div className="space-y-1 min-h-[44px]">
                  {abs && (
                    <div className={clsx('rounded-lg px-2 py-1 text-xs border', abs.status === 'approved' ? 'bg-sky-100 border-sky-200 text-sky-900' : 'bg-white border-dashed border-sky-300 text-sky-800', cell.length > 0 && abs.status === 'approved' && 'ring-2 ring-red-400')} data-testid="plan-absence" title={cell.length > 0 && abs.status === 'approved' ? 'Schicht trotz genehmigter Abwesenheit geplant' : undefined}>
                      <span className="font-semibold">{ABSENCE_LABELS[abs.type] ?? abs.type}</span>
                      {partOfDay(abs, undefined, '½')}
                      {abs.status === 'requested' ? ' · beantragt' : ''}
                    </div>
                  )}
                  {duties[`${u.id} ${d}`] && (
                    <div className="rounded-lg px-2 py-0.5 text-xs bg-violet-50 text-violet-900 border border-violet-200 tabular-nums" data-testid="plan-duty" title="Rufbereitschaft">
                      <PhoneCall className="w-3 h-3 inline mr-1" aria-label="Rufbereitschaft" />
                      {duties[`${u.id} ${d}`]}
                    </div>
                  )}
                  {wishes.map((a) => (
                    <div key={a.id} data-testid="plan-wish" title={availabilityText(a)} className={clsx('rounded-lg px-2 py-0.5 text-xs border border-dashed', a.kind === 'no' ? 'bg-gray-100 border-gray-300 text-gray-700' : 'bg-emerald-50 border-emerald-300 text-emerald-800', a.kind === 'no' && blocked && 'ring-2 ring-amber-400')}>
                      {a.kind === 'no' ? 'kann nicht' : 'gern'}
                      {a.start && a.end ? ` ${a.start}–${a.end}` : a.start ? ` ab ${a.start}` : a.end ? ` bis ${a.end}` : ''}
                    </div>
                  ))}
                  {cell.map((s) => (
                    <button key={s.id} onClick={() => (picked ? pick([s.id]) : edit(s))} aria-pressed={picked ? picked.has(s.id) : undefined} disabled={!!picked && !here(s)} className={clsx('w-full text-left rounded-lg px-2 py-1 text-xs border', picked?.has(s.id) && PICKED, !here(s) ? 'bg-white border-line text-muted' : s.status === 'published' ? 'bg-brand-soft border-brand/30 text-brand' : 'bg-amber-50 border-amber-200 text-amber-900')}>
                      <div className="font-semibold tabular-nums">
                        {s.start}–{s.end}
                      </div>
                      <div className="opacity-80">
                        {where(s)} · {fmtH(net(s))}
                        {s.changed ? ' · geändert' : ''}
                        {s.adopted ? ' ✓' : ''}
                      </div>
                      {lacking(qualifications, held, u.id, s.needs, s.date).length > 0 && <div className="font-semibold text-red-700 [overflow-wrap:anywhere]" data-testid="plan-lacks">ohne {lacking(qualifications, held, u.id, s.needs, s.date).map((x) => x.name).join(', ')}</div>}
                    </button>
                  ))}
                  {old.map((s) => (
                    <button key={`old-${s.id}`} onClick={() => edit({ ...s })} disabled={!s.removed || !!picked} className="w-full text-left rounded-lg px-2 py-1 text-xs border border-dashed border-line text-muted" data-testid="plan-outdated" title="Für die Person sichtbar, bis die Woche veröffentlicht wird">
                      <div className="tabular-nums line-through">
                        {s.start}–{s.end}
                      </div>
                      <div>{s.removed ? 'entfällt' : 'verschoben'}</div>
                    </button>
                  ))}
                  {!picked && !closed && (
                    <button className="w-full rounded-lg border border-dashed border-line text-muted text-xs py-1 max-sm:py-2.5 hover:bg-black/5" onClick={() => add(d, u.id)} aria-label={`Schicht hinzufügen: ${u.name}, ${fmtDate(d, { year: false })}`}>
                      <Plus className="w-3 h-3 inline" />
                    </button>
                  )}
                </div>
              </td>
            );
          })}
          <td className={clsx('text-right tabular-nums font-medium', u.weeklyMinutes > 0 && whole[u.id] > u.weeklyMinutes ? 'text-amber-700' : '')}>
            {fmtH(totals[u.id] ?? 0)}
            {whole[u.id] !== totals[u.id] && <div className="text-xs font-normal whitespace-normal">insgesamt {fmtH(whole[u.id])}</div>}
            {u.weeklyMinutes > 0 && whole[u.id] > u.weeklyMinutes && <div className="text-xs font-normal whitespace-normal">{fmtH(whole[u.id] - u.weeklyMinutes, true)} zum Vertrag</div>}
            {costs?.[u.id] && (totals[u.id] ?? 0) > 0 && <div className="text-xs font-normal text-muted">{costs[u.id]?.cost != null ? fmtEuro(costs[u.id].cost as number) : 'kein Satz'}</div>}
          </td>
        </tr>
      ))}
      {folded && (
        <tr>
          {/* on a phone there are three columns only: a wider cell would push them aside */}
          <td colSpan={3} className="text-sm [overflow-wrap:anywhere] whitespace-normal" data-testid="idle-people">
            <button className="underline text-left" onClick={() => setEverybody(!everybody)} aria-expanded={everybody}>
              {everybody ? 'Personen nach Bedarf ohne Schicht ausblenden' : `${idle.length} weitere kommen nach Bedarf und haben diese Woche keine Schicht`}
            </button>
            {!everybody && <div className="text-xs text-muted">{idle.map((u) => u.name).join(', ')}</div>}
          </td>
          <td colSpan={days.length - 1} className="max-sm:hidden" />
        </tr>
      )}
    </>
  );
});

const needsFor = (r: StaffingRule) => (r.qualificationId ? [r.qualificationId] : []);

export function Planner({ monday, days, holidays, today, departments, department, users: everybody, shifts, open: allOpen, outdated, drafts, printable, projects, projectNames, templates, qualifications, held, prevWeekCount, absences, availability, duties, usual, guests: allGuests, staffing, gaps: allGaps, staffed, replace, canAllowWeekend, canAllowYouth, askSplit, canSeeCost, costs, budgetWeekly, departmentsBudget }: Props) {
  const router = useRouter();
  const places = usePlaces();
  const where = useCallback((x: Pick<Shift, 'location' | 'projectId'>) => [projectNames[x.projectId ?? ''], (!projectNames[x.projectId ?? ''] || saysPlace(x.location, true, places.standard)) && placeLabel(x.location)].filter(Boolean).join(' · '), [projectNames, places.standard]);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  // on a phone the plan itself comes first: what is needed less often waits behind "Weitere"
  const [more, setMore] = useState(false);
  const closed = useAfterTrial();
  const less = more || closed ? '' : 'max-sm:hidden';
  const said = useRef<HTMLDivElement>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; more?: Array<{ label: string; run: () => void }> } | null>(null);
  const [under, setUnder] = useState<UnderPlanned[]>([]);
  const [checks, setChecks] = useState<Array<{ userId: string; userName: string; hospitality?: boolean; violations: Array<{ code: string; severity: 'error' | 'warn' | 'info'; date: string; message: string; legalRef: string }> }> | null>(null);
  const [replacing, setReplacing] = useState<string | null>(null);
  useEffect(() => {
    if (replace && !closed) setReplacing(replace);
  }, [replace, closed]);
  const [wishesOf, setWishesOf] = useState<string | null>(null);
  // a phone shows one day of the week at a time, the same weekday when the week changes
  const [shownDay, setShownDay] = useState(Math.max(0, days.indexOf(today)));
  /** For how many weeks this one is copied, while somebody chooses. */
  const [ahead, setAhead] = useState<{ times: number; every: number } | null>(null);
  const [picked, setPicked] = useState<Set<string> | null>(null);
  const [changing, setChanging] = useState(false);
  const several = useRef<HTMLButtonElement>(null);
  /** The button that opened the window is gone after a change, so the focus goes to the one before it. */
  const goBack = useRef(false);
  useEffect(() => {
    if (!goBack.current || busy) return;
    goBack.current = false;
    several.current?.focus();
  }, [busy, changing, picked]);
  const [staffingOpen, setStaffingOpen] = useState(false);
  const [filling, setFilling] = useState(false);
  const [newTpl, setNewTpl] = useState<Partial<Template> | null>(null);
  // with the people of other departments who work for this one in the week
  const users = useMemo(() => everybody.filter((u) => !department || u.departmentId === department || shifts.some((x) => x.userId === u.id && x.departmentId === department)), [everybody, department, shifts]);
  const guests = useMemo(() => allGuests.filter((g) => !department || g.departmentId === department), [allGuests, department]);
  const open = useMemo(() => allOpen.filter((x) => !department || x.countsFor === department), [allOpen, department]);
  const fillable = useMemo(() => open.filter((x) => x.date >= today), [open, today]);
  /** With the rule each belongs to; on the page of a department only its own. */
  const gaps = useMemo(() => allGaps.flatMap((g) => staffing.filter((r) => r.id === g.ruleId && (!department || r.departmentId === department)).map((rule) => ({ ...g, rule }))), [allGaps, staffing, department]);
  const here = useCallback((x: Shift) => !department || x.departmentId === department, [department]);
  /** Of what was chosen, what is on the page: another department or a change elsewhere takes shifts away. */
  const chosen = useMemo(() => {
    const shown = new Set(users.map((u) => u.id));
    return picked ? [...open.map((x) => ({ id: x.id, userId: null })), ...shifts.filter((x) => shown.has(x.userId) && here(x)).map((x) => ({ id: x.id, userId: x.userId }))].filter((x) => picked.has(x.id)) : [];
  }, [picked, users, shifts, open, here]);
  /** Chooses these, or none of them when all were chosen already. */
  const pick = useCallback((ids: string[]) => {
    setMsg(null);
    setPicked((before) => {
      const next = new Set(before);
      const all = ids.every((id) => next.has(id));
      for (const id of ids) all ? next.delete(id) : next.add(id);
      return next;
    });
  }, []);
  const [totals, whole] = useMemo(() => {
    const sums = (list: Shift[]) => {
      const out: Record<string, number> = Object.fromEntries(users.map((u) => [u.id, 0]));
      for (const x of list) if (x.userId in out) out[x.userId] += net(x);
      return out;
    };
    return [sums(shifts.filter(here)), sums(shifts)];
  }, [users, shifts, here]);
  const { labor, over } = useMemo(() => {
    const plan = (id: string | null, budget: number | null | undefined) => summarizeLaborPlan(shifts.filter((x) => !id || x.departmentId === id), costs, budget);
    return {
      labor: plan(department, department ? departments.find((d) => d.id === department)?.weeklyBudget : (budgetWeekly ?? departmentsBudget)),
      over: departments.filter((d) => plan(d.id, d.weeklyBudget).status === 'over').map((d) => d.id),
    };
  }, [shifts, costs, departments, department, budgetWeekly, departmentsBudget]);
  /** How many work on each day. */
  const onDuty = useMemo(() => {
    const shown = new Set(users.map((u) => u.id));
    return days.map((d) => new Set([...shifts.filter((x) => x.date === d && shown.has(x.userId) && here(x)), ...guests.filter((g) => g.date === d && !g.away)].map((x) => x.userId)).size);
  }, [users, shifts, days, here, guests]);
  const toFill = useMemo(() => openShiftCost(open.map((x) => ({ ...x, departmentId: x.countsFor })), everybody, costs), [open, everybody, costs]);
  const withOpen = labor.budget && toFill.cost ? labor.cost + toFill.cost - labor.budget : 0;
  const contractMinutes = useMemo(() => users.reduce((a, u) => a + (!department || u.departmentId === department ? u.weeklyMinutes : 0), 0), [users, department]);
  const [budgetInput, setBudgetInput] = useState<string | null>(null);
  async function saveBudget() {
    if (budgetInput === null) return;
    const v = budgetInput.trim() === '' ? null : parseEuro(budgetInput);
    if (budgetInput.trim() !== '' && (v === null || v > 10_000_000)) return setMsg({ ok: false, text: 'Bitte einen Betrag in Euro eingeben, z. B. 1.500.' });
    setBusy('budget');
    const r = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ laborBudgetWeekly: v }) });
    setBusy(null);
    if (!r.ok) return setMsg({ ok: false, text: 'Budget konnte nicht gespeichert werden.' });
    setBudgetInput(null);
    router.refresh();
  }

  /** Opens or closes the window for a shift; what was said before does not belong into it, and its errors not on the page. */
  const edit = useCallback((shift: Editing | null) => {
    setMsg(null);
    setEditing(shift);
  }, []);

  function editTemplate(template: typeof newTpl) {
    setMsg(null);
    setNewTpl(template);
  }

  /** A template of two parts makes two shifts, which one that exists cannot become. */
  const fitting = templates.filter((t) => !editing?.id || !t.second);
  /** What a finding is about; one about the whole week stands at its last day, where there may be no shift. */
  const shiftsOf = (userId: string, date: string) => {
    const own = shifts.filter((x) => x.userId === userId);
    const then = own.filter((x) => x.date === date);
    return then.length ? then : own;
  };
  const namesOf = (needs: string[]) => qualifications.filter((q) => needs.includes(q.id)).map((q) => q.name).join(', ');
  /** Who of the people chosen lacks something for the shift, on the day that is worst. */
  const lacks = [editing?.userId, ...(editing?.people ?? [])].flatMap((id) => {
    if (!id) return [];
    const [most] = [editing!.date, ...(editing!.also ?? [])].filter((d): d is string => !!d).sort().map((d) => lacking(qualifications, held, id, editing!.needs ?? [], d)).sort((a, b) => b.length - a.length);
    return most?.length ? [`${everybody.find((u) => u.id === id)?.name}: ${lacksText(most)}.`] : [];
  });

  /** What a new shift starts with: the times just entered, because the next person mostly works the same. */
  const [latest, setLatest] = useState<Pick<Editing, 'start' | 'end' | 'breakMinutes' | 'second' | 'location' | 'projectId' | 'needs' | 'userId'> | null>(null);
  /** The times of the shift entered last; where it is and its qualifications only for the same person. */
  const lastFor = useCallback((userId?: string) => latest && (({ userId: of, location, projectId, needs, second, ...times }) => ({ ...times, ...(of === userId ? { location, projectId, needs, second } : { second: second && { start: second.start, end: second.end, breakMinutes: second.breakMinutes } }) }))(latest), [latest]);
  const fromTemplate = useCallback((date: string, userId?: string) => ({ date, start: templates[0]?.start ?? '08:00', end: templates[0]?.end ?? '16:30', breakMinutes: templates[0]?.breakMinutes ?? 30, location: usual[userId ?? ''] ?? templates[0]?.location ?? places.standard, projectId: templates[0]?.projectId ?? null, needs: templates[0]?.needs ?? [], second: templates[0]?.second ?? null, ...lastFor(userId) }), [lastFor, templates, places.standard, usual]);
  const add = useCallback((date: string, userId: string) => edit({ ...fromTemplate(date, userId), userId }), [edit, fromTemplate]);

  async function post(body: Record<string, unknown>) {
    setBusy(String(body.action));
    setMsg(null);
    const r = await fetch('/api/admin/shifts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => ({}));
    setBusy(null);
    if (!r?.ok) {
      setMsg({ ok: false, text: r ? d.error || 'Das hat nicht funktioniert. Bitte noch einmal versuchen.' : 'Keine Verbindung. Bitte noch einmal versuchen.' });
      return null;
    }
    return d;
  }
  /** The findings of the check stay on the page; after a change they are looked for again. */
  async function changed() {
    router.refresh();
    if (checks) await check();
  }
  async function changePicked(change: ShiftChange & { remove?: boolean }) {
    const n = chosen.length;
    const d = await post({ action: 'change', shifts: chosen, ...change });
    if (!d) return;
    setChanging(false);
    setPicked(null);
    goBack.current = true;
    await changed();
    setMsg({ ok: true, text: `${n === 1 ? 'Eine Schicht' : `${n} Schichten`} ${change.remove ? 'entfernt' : 'geändert'}.${d.pending ? ' Die Leute sehen es, sobald du die Woche wieder veröffentlichst.' : ''}` });
  }
  async function save() {
    if (!editing) return;
    if (!editing.id && editing.second && (!editing.second.start || !editing.second.end)) return setMsg({ ok: false, text: 'Bitte Beginn und Ende des zweiten Teils angeben.' });
    if (!editing.date || !editing.start || !editing.end) return setMsg({ ok: false, text: 'Bitte Datum, Beginn und Ende angeben.' });
    const shift = { id: editing.id, date: editing.date, start: editing.start, end: editing.end, breakMinutes: Number(editing.breakMinutes ?? 30), location: editing.location ?? places.standard, projectId: editing.projectId ?? null, note: editing.note ?? null, needs: editing.id && !editing.needsChosen ? undefined : editing.needs, also: editing.id ? undefined : editing.also, people: editing.id ? undefined : editing.people, second: editing.id ? undefined : (editing.second ?? undefined) };
    const d = await post(editing.userId ? { action: 'upsert', shift: { ...shift, userId: editing.userId } } : { action: 'open', shift: { ...shift, departmentId: editing.departmentId ?? null, count: editing.count || 1 } });
    if (d) {
      if (!shift.id) setLatest({ start: shift.start, end: shift.end, breakMinutes: shift.breakMinutes, second: editing.second ?? null, location: shift.location, projectId: shift.projectId, needs: editing.needs ?? [], userId: editing.userId });
      setEditing(null);
      await changed();
    }
  }
  /** What would fill the gap, or the open shift that only has to ask for the qualification. */
  function editGap(d: string, g: (typeof gaps)[number]) {
    const there = openForGap(g, g.rule, open)[0];
    if (there) return edit({ ...there, needs: [...there.needs, g.rule.qualificationId!], needsChosen: true });
    edit({ ...fromTemplate(d), ...shiftsForGap(g)[0], second: null, projectId: g.rule.projectId, departmentId: g.rule.departmentId ?? department, needs: needsFor(g.rule), count: g.missing });
  }
  /** Writes out everything that is missing in this week, for somebody to be found. */
  async function fillGaps() {
    let n = 0;
    // an open shift that stands there already only has to ask for the qualification
    const raised = new Map<string, OpenShift>();
    const rest = gaps.map((g) => {
      let missing = g.missing;
      for (; missing > 0; missing--) {
        const found = openForGap(g, g.rule, open.map((x) => raised.get(x.id) ?? x));
        if (!found.length) break;
        for (const x of found) raised.set(x.id, { ...x, needs: [...x.needs, g.rule.qualificationId!] });
      }
      return { ...g, missing };
    });
    for (const { id, date, start, end, breakMinutes, location, projectId, note, departmentId, needs } of raised.values()) if (!(await post({ action: 'open', shift: { id, date, start, end, breakMinutes, location, projectId, note, departmentId, needs, count: 1 } }))) return router.refresh();
    for (const { ruleId, missing, dates, ...times } of shiftsForGaps(rest.filter((g) => g.missing))) {
      const rule = staffing.find((r) => r.id === ruleId)!;
      const d = await post({ action: 'open', shift: { ...times, date: dates[0], also: dates.slice(1), location: places.standard, projectId: rule.projectId, departmentId: rule.departmentId ?? department, needs: needsFor(rule), count: missing } });
      if (!d) return router.refresh(); // what went before is in the plan
      n += d.count;
    }
    await changed();
    const added = n > 0 && `${n === 1 ? 'Eine offene Schicht' : `${n} offene Schichten`} eingetragen.`;
    const asks = raised.size > 0 && `${raised.size === 1 ? 'Eine offene Schicht verlangt' : `${raised.size} offene Schichten verlangen`} jetzt die Qualifikation.`;
    setMsg({ ok: true, text: `${[added, asks].filter(Boolean).join(' ')} Tipp eine an, um jemanden zu suchen.`, more: [{ label: 'Automatisch besetzen', run: () => setFilling(true) }] });
  }
  async function filled({ given, left }: FillResult) {
    setFilling(false);
    await changed();
    const rest = left ? ` ${leftText(left)}` : '';
    if (!given.length) return setMsg({ ok: true, text: `Keine Schicht eingeteilt.${rest}` });
    const undo = async () => {
      const d = await post({ action: 'unfill', shifts: given });
      if (!d) return;
      await changed();
      setMsg({ ok: true, text: d.count === given.length ? 'Zurückgenommen, die Schichten sind wieder offen.' : `${d.count} von ${given.length} sind wieder offen. Die anderen wurden inzwischen geändert oder veröffentlicht.` });
    };
    setMsg({ ok: true, text: `${given.length === 1 ? 'Eine Schicht' : `${given.length} Schichten`} eingeteilt, als Entwurf. Die Leute erfahren es erst, wenn du die Woche veröffentlichst.${rest}`, more: [{ label: 'Rückgängig', run: undo }] });
  }
  async function remove(id: string) {
    const d = await post({ action: editing?.userId ? 'delete' : 'open_delete', id });
    if (d) {
      setEditing(null);
      await changed();
      if (d.pending) setMsg({ ok: true, text: 'Schicht entfernt. Sie bleibt für die Person sichtbar, bis du die Woche veröffentlichst; dann wird sie informiert.' });
    }
  }
  /** Copies a week to one or more others; what was left out can be added with one more click. */
  async function copy(from: string, to: string[], where: string, more: { onHolidays?: boolean; absentAsOpen?: boolean } = {}) {
    const d = { copied: 0, open: 0, locked: 0, absent: 0, holiday: 0 };
    for (const [done, week] of to.entries()) {
      const one = await post({ action: 'copy', fromMonday: from, toMonday: week, oneOfMany: to.length > 1, ...more });
      if (!one) {
        if (done) setMsg((m) => m && { ...m, text: `${m.text} ${done === 1 ? 'Die erste Woche ist' : `Die ersten ${done} Wochen sind`} schon übernommen, ein neuer Versuch ergänzt nur den Rest.` });
        return router.refresh();
      }
      for (const k of Object.keys(d) as Array<keyof typeof d>) d[k] += one[k];
    }
    setAhead(null);
    const text = [
      `${d.copied === 1 ? 'Eine Schicht' : `${d.copied || 'Keine'} Schichten`} ${where} übernommen (als Entwurf)${d.open ? `, dazu ${d.open === 1 ? 'eine offene' : `${d.open} offene`}` : ''}.`,
      d.absent ? `${d.absent} ausgelassen, weil die Person abwesend ist.` : '',
      d.holiday ? `${d.holiday} ausgelassen, weil Feiertag ist.` : '',
    ];
    const again = [...(d.absent ? [{ label: 'Als offene Schichten eintragen', run: () => copy(from, to, where, { ...more, absentAsOpen: true }) }] : []), ...(d.holiday ? [{ label: 'Auch am Feiertag übernehmen', run: () => copy(from, to, where, { ...more, onHolidays: true }) }] : [])];
    await changed();
    setMsg({ ok: true, text: `${text.filter(Boolean).join(' ')}${lockedHint(d.locked)}`, more: again });
  }
  async function check() {
    const d = await post({ action: 'check', monday });
    if (!d) return;
    setChecks(d.checks);
    setUnder(d.under);
  }
  /** A rule of the whole company that fits its trade; the plan is checked again. */
  async function allow(rule: 'weekendWork' | 'youthHospitality') {
    setBusy(rule);
    const r = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { [rule]: true } }) }).catch(() => null);
    setBusy(null);
    if (!r?.ok) return setMsg({ ok: false, text: (await r?.json().catch(() => null))?.error || 'Das konnte nicht gespeichert werden. Bitte noch einmal versuchen.' });
    router.refresh();
    await check();
  }
  const weekNo = (w: string) => Number(isoWeekKey(w).slice(-2));
  /** What was planned for several weeks can be made known at once. */
  const laterWeeks = (weeks: string[]) => (weeks.length ? [{ label: weeks.length === 1 ? `Auch KW ${weekNo(weeks[0])} veröffentlichen` : `Auch die ${weeks.length} weiteren Wochen veröffentlichen (KW ${weeks.map(weekNo).join(', ')})`, run: () => publishLater(weeks) }] : []);
  /** Week by week, each with its own check; the first one with something to look at is where it ends. */
  async function publishLater(weeks: string[]) {
    const sum = { published: 0, removed: 0, locked: 0, foreign: 0 };
    const tell: string[] = [];
    let mailed = 0;
    const done = (n: number) => `${n ? `KW ${weeks.slice(0, n).map(weekNo).join(', ')}: ${sum.published === 1 ? 'eine Schicht' : `${sum.published} Schichten`} veröffentlicht${sum.removed ? `, ${sum.removed} entfernt` : ''}. ` : ''}`;
    const left = () => `${lockedHint(sum.locked)}${foreignHint(sum.foreign)}`;
    const rest = () => (tell.length ? `Bitte selbst Bescheid geben: ${Array.from(new Set(tell)).join(', ')}. ` : '');
    for (const [n, week] of weeks.entries()) {
      const d = await post({ action: 'publish', monday: week, force: false });
      if (!d) {
        if (n) setMsg((m) => m && { ...m, text: `${done(n)}${rest()}${m.text}${left()}` });
        return router.refresh();
      }
      if (d.stopped) {
        router.refresh();
        return setMsg({ ok: false, text: `${done(n)}${rest()}KW ${weekNo(week)} hat Hinweise und ist noch nicht veröffentlicht.${left()}`, more: [{ label: `KW ${weekNo(week)} ansehen`, run: () => router.push(`/admin/dienstplan?w=${week}${department ? `&abt=${department}` : ''}`) }] });
      }
      for (const k of Object.keys(sum) as Array<keyof typeof sum>) sum[k] += d[k] ?? 0;
      tell.push(...d.notSent, ...(d.noAddress ?? []));
      mailed += d.mailed ?? 0;
    }
    setMsg({ ok: true, text: `${done(weeks.length)}${gotMail(mailed)}${mailed ? ' ' : ''}${rest()}${left()}` });
    router.refresh();
  }
  async function publish(force = false) {
    const d = await post({ action: 'publish', monday, force });
    if (!d) return;
    if (d.stopped) {
      setChecks(d.checks);
      setUnder(d.under);
      const illegal = d.checks.some((c: { violations: Array<{ severity: string }> }) => c.violations.some((v) => v.severity === 'error'));
      setMsg({ ok: false, text: `Noch nicht veröffentlicht: ${illegal ? 'Der Plan verletzt gesetzliche Grenzen' : 'Es gibt offene Hinweise'} (siehe Prüfung). Korrigieren oder bewusst „trotzdem veröffentlichen“.` });
      return;
    }
    setMsg({ ok: true, text: `${d.published === 1 ? 'Eine Schicht' : `${d.published} Schichten`} veröffentlicht${d.removed ? `, ${d.removed} entfernt` : ''}. ${d.notSent.length ? `Die E-Mail an ${d.notSent.join(', ')} konnte nicht gesendet werden, bitte selbst Bescheid geben.` : gotMail(d.mailed)}${allOpen.length ? ` Noch offen: ${allOpen.length === 1 ? 'eine Schicht' : `${allOpen.length} Schichten`} ohne Person.` : ''}${d.under.length ? ` Weniger Stunden als vereinbart: ${shortOf(d.under, 3)}${d.under.length > 3 ? ' (siehe AZG-Prüfung)' : ''}.` : ''}${lockedHint(d.locked)}${d.noAddress?.length ? ` Ohne E-Mail-Adresse, bitte Bescheid geben oder auf die Stempeluhr am Tablet verweisen: ${d.noAddress.join(', ')}.` : ''}${foreignHint(d.foreign)}` , more: laterWeeks(d.later ?? []) });
    setChecks(null);
    router.refresh();
  }
  async function saveTemplate() {
    if (!newTpl) return;
    if (!newTpl.name || !newTpl.start || !newTpl.end || (newTpl.second && (!newTpl.second.start || !newTpl.second.end))) return setMsg({ ok: false, text: 'Bitte Name, Beginn und Ende angeben.' });
    const d = await post({ action: 'template', name: newTpl.name, start: newTpl.start, end: newTpl.end, breakMinutes: Number(newTpl.breakMinutes ?? 30), location: newTpl.location ?? places.standard, projectId: newTpl.projectId ?? null, color: newTpl.color ?? null, needs: newTpl.needs ?? [], second: newTpl.second ?? undefined });
    if (d) {
      setNewTpl(null);
      router.refresh();
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {!closed && (
          <>
            <button className="btn-ghost btn-sm border border-line" onClick={() => copy(addDays(monday, -7), [monday], 'aus der Vorwoche')} disabled={busy !== null || prevWeekCount === 0} title={prevWeekCount ? `${prevWeekCount} ${prevWeekCount === 1 ? 'Schicht' : 'Schichten'} in der Vorwoche` : 'Vorwoche leer'}>
              <Copy className="w-4 h-4" /> Vorwoche kopieren
            </button>
            <button
              className={clsx('btn-ghost btn-sm border border-line', less)}
              onClick={() => {
                setMsg(null);
                setAhead({ times: 1, every: 1 });
              }}
              disabled={busy !== null || shifts.length + allOpen.length === 0}
            >
              <CopyPlus className="w-4 h-4" /> Weiter kopieren
            </button>
            <button
              ref={several}
              className={clsx('btn-ghost btn-sm border border-line', !picked && less)}
              aria-pressed={!!picked}
              onClick={() => {
                setMsg(null);
                setPicked(picked ? null : new Set());
              }}
              disabled={busy !== null || (!picked && shifts.length + open.length === 0)}
            >
              <ListChecks className="w-4 h-4" /> Mehrere ändern
            </button>
            <button className="btn-secondary btn-sm" onClick={check} disabled={busy !== null || shifts.length === 0}>
              {busy === 'check' ? <Spinner /> : 'AZG-Prüfung'}
            </button>
            <button className="btn-primary btn-sm max-sm:order-first" onClick={() => publish(false)} disabled={busy !== null || drafts === 0} data-testid="publish-week">
              {busy === 'publish' ? <Spinner /> : <Send className="w-4 h-4" />} Veröffentlichen & informieren
            </button>
            <button className="btn-ghost btn-sm border border-line sm:hidden" aria-expanded={more} onClick={() => setMore(!more)}>
              {more ? 'Weniger' : 'Weitere'}
            </button>
          </>
        )}
        <button className={clsx('btn-ghost btn-sm border border-line', less)} onClick={() => window.print()} disabled={!printable}>
          <Printer className="w-4 h-4" /> Drucken
        </button>
        {projects.length > 0 && (
          <Link className={clsx('btn-ghost btn-sm border border-line', less)} href={`/admin/dienstplan/projekte?w=${monday}`}>
            <FolderKanban className="w-4 h-4" /> Nach Projekt
          </Link>
        )}
        <Link className={clsx('btn-ghost btn-sm border border-line', less)} href="/admin/qualifikationen">
          <BadgeCheck className="w-4 h-4" /> Qualifikationen
        </Link>
        <Link className={clsx('btn-ghost btn-sm border border-line', less)} href="/admin/rufbereitschaft">
          <PhoneCall className="w-4 h-4" /> Rufbereitschaft
        </Link>
        {!closed && (
          <button className={clsx('btn-ghost btn-sm border border-line', less)} onClick={() => setStaffingOpen(true)}>
            <Users className="w-4 h-4" /> Mindestbesetzung
          </button>
        )}
        {!closed && (
          <div className={clsx('ml-auto flex flex-wrap gap-1 items-center text-xs', less)}>
            <span className="text-muted mr-1">Vorlagen:</span>
            {templates.map((t) => (
              <span key={t.id} className="badge bg-white border border-line gap-1" style={{ borderColor: t.color || undefined }}>
                {t.name} {t.start}–{t.end}{partTimes(t.second)}
                <button className="text-muted hover:text-red-700" onClick={() => post({ action: 'template_delete', id: t.id }).then(() => router.refresh())} aria-label="Vorlage löschen">
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            <button className="btn-ghost btn-sm" onClick={() => editTemplate({ name: '', start: '08:00', end: '16:30', breakMinutes: 30, location: places.standard })}>
              + Vorlage
            </button>
          </div>
        )}
      </div>
      {/* always there, so that screen readers tell what is new in it */}
      <div role="status" tabIndex={-1} ref={said} className={msg ? '' : 'sr-only'}>
        {msg && (
          <p className={`text-sm rounded-lg px-3 py-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
            {msg.text}
            {msg.more?.map((m) => (
              <button
                key={m.label}
                className="ml-2 underline font-semibold"
                onClick={() => {
                  said.current?.focus(); // the button goes away with the message
                  m.run();
                }}
                disabled={busy !== null}
              >
                {m.label}
              </button>
            ))}
          </p>
        )}
      </div>

      {drafts > 0 && days[6] >= today && monday < addDays(today, 14) && (
        <p className="text-sm text-muted" data-testid="short-notice">
          Bis zu dieser Woche sind es weniger als zwei Wochen. Teilst du die Arbeitszeit ein, muss sie mindestens zwei Wochen vorher bekannt sein (§ 19c AZG). Kurzfristige Schichten also mit den Leuten vereinbaren und prüfen, ob der Kollektivvertrag etwas anderes vorsieht.
        </p>
      )}

      {checks && (
        <section className="card p-4">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">AZG-Prüfung des Plans</h2>
            <button className="btn-ghost btn-sm" onClick={() => setChecks(null)}>
              Schließen
            </button>
          </div>
          {days
            // on a Sunday the holiday brings nothing on top
            .filter((d) => holidays[d]?.statutory && isoWeekday(d) !== 7)
            .map((d) => ({ d, on: new Set(shifts.filter((x) => x.date === d && users.some((u) => u.id === x.userId)).map((x) => x.userId)).size }))
            .filter((x) => x.on > 0)
            .map(({ d, on }) => (
              <p key={d} className="text-sm mt-1" data-testid="holiday-work">
                {fmtDate(d, { weekday: true, year: false })} ist {holidays[d].name}: {on === 1 ? '1 Person ist' : `${on} Personen sind`} eingeteilt. Die Stunden an diesem Tag kommen zum Feiertagsentgelt dazu <span className="text-muted">(ARG § 9 Abs 5)</span>.
              </p>
            ))}
          {under.length > 0 && (
            <p className="text-sm mt-1" data-testid="under-planned">
              Weniger Stunden geplant als vereinbart: {shortOf(under)}. <span className="text-muted">Was fehlt, steht am Ende als Minus im Zeitkonto.</span>
            </p>
          )}
          {checks.every((c) => c.violations.length === 0) ? (
            <p className="text-sm text-emerald-700 mt-1">Keine Auffälligkeiten – Höchstgrenzen, Pausen und Ruhezeiten eingehalten.</p>
          ) : (
            <ul className="text-sm mt-2 space-y-1">
              {checks
                .filter((c) => c.violations.length)
                .flatMap((c) =>
                  c.violations.map((v, i) => (
                    <li key={c.userId + i} className="flex items-start gap-2">
                      <SeverityBadge severity={v.severity} />
                      <span>
                        <strong>{c.userName}</strong> {fmtDate(v.date, { year: false })}: {v.message} <span className="text-muted">({v.legalRef})</span>
                        {shiftsOf(c.userId, v.date).map((x) => (
                          <button key={x.id} className="ml-2 underline font-medium" onClick={() => edit(x)} aria-label={`Schicht ${x.start}–${x.end} von ${c.userName} am ${fmtDate(x.date, { year: false })} ändern`}>
                            {x.date !== v.date && `${WEEKDAYS_SHORT[isoWeekday(x.date) - 1]} `}
                            {x.start}–{x.end} ändern
                          </button>
                        ))}
                      </span>
                    </li>
                  )),
                )}
            </ul>
          )}
          {canAllowWeekend && checks.some((c) => c.violations.some((v) => v.code === 'WEEKEND_REST_SHORT')) && (
            <div className="mt-3 rounded-lg px-3 py-2 bg-amber-50 text-sm text-amber-900">
              <p>Arbeitet ihr regelmäßig am Wochenende, etwa im Gastgewerbe, im Handel oder in der Pflege? Dann muss die Wochenruhe von 36 Stunden nicht am Wochenende liegen, sondern irgendwann in der Woche (ARG § 4).</p>
              <button className="btn-secondary btn-sm mt-2" onClick={() => allow('weekendWork')} disabled={busy !== null}>
                {busy === 'weekendWork' ? <Spinner /> : 'Ja, bei uns ist Wochenendarbeit erlaubt'}
              </button>
              <p className="text-xs mt-1">Gilt für den ganzen Betrieb und steht unter Einstellungen bei den Arbeitszeitregeln.</p>
            </div>
          )}
          {askSplit && checks.some((c) => c.violations.some((v) => v.code === 'REST_TOO_SHORT')) && (
            <div className="mt-3 rounded-lg px-3 py-2 bg-amber-50 text-sm text-amber-900" data-testid="ask-split">
              <p>Geteilte Dienste in Küche oder Service? Dort reichen danach 8 statt 11 Stunden Ruhe, wenn sie später ausgeglichen werden (AZG § 12 Abs 2a).</p>
              <Link href="/admin/einstellungen#geteilte-dienste" className="btn-secondary btn-sm mt-2">Abteilungen auswählen</Link>
            </div>
          )}
          {canAllowYouth && checks.some((c) => c.hospitality) && (
            <div className="mt-3 rounded-lg px-3 py-2 bg-amber-50 text-sm text-amber-900" data-testid="allow-youth">
              <p>Seid ihr ein Betrieb im Gastgewerbe? Dann dürfen Jugendliche ab 16 bis 23 Uhr und an jedem zweiten Sonntag arbeiten (KJBG §§ 17, 18).</p>
              <button className="btn-secondary btn-sm mt-2" onClick={() => allow('youthHospitality')} disabled={busy !== null}>
                {busy === 'youthHospitality' ? <Spinner /> : 'Ja, wir sind im Gastgewerbe'}
              </button>
              <p className="text-xs mt-1">Gilt für den ganzen Betrieb und steht unter Einstellungen bei den Arbeitszeitregeln.</p>
            </div>
          )}
          {drafts > 0 && checks.some((c) => c.violations.length) && (
            <button className="btn-danger btn-sm mt-3" onClick={() => publish(true)} disabled={busy !== null}>
              Trotzdem veröffentlichen (wird protokolliert)
            </button>
          )}
        </section>
      )}

      {departments.length > 0 && (
        <nav aria-label="Abteilung" className="flex flex-wrap items-center gap-1">
          {[{ id: null, name: 'Alle', weeklyBudget: null }, ...departments].map((d) => {
            return (
              <Link key={d.id ?? 'all'} href={`/admin/dienstplan?w=${monday}${d.id ? `&abt=${d.id}` : ''}`} scroll={false} aria-current={department === d.id ? 'true' : undefined} className={clsx('tab', department === d.id && 'tab-active')}>
                {d.name}
                {d.id && over.includes(d.id) && <span className="text-red-700"> · über Budget</span>}
              </Link>
            );
          })}
          {department && <span className="text-xs text-muted">Prüfen, Kopieren und Veröffentlichen gelten für alle Abteilungen.</span>}
        </nav>
      )}

      <section className="card p-4" data-testid="labor-summary">
        <div className="flex flex-wrap items-end gap-x-8 gap-y-3">
          <div>
            <div className="text-xs uppercase tracking-wide text-muted">Geplant diese Woche</div>
            <div className="text-xl font-bold tabular-nums">{fmtH(labor.minutes)}</div>
            {toFill.minutes > 0 && <div className="text-xs font-semibold text-red-700" data-testid="open-hours">dazu {fmtH(toFill.minutes)} offen</div>}
            <div className="text-xs text-muted">Vertragsstunden im Team {fmtH(contractMinutes)}</div>
          </div>
          {canSeeCost && (
            <>
              <div>
                <div className="text-xs uppercase tracking-wide text-muted">Personalkosten laut Plan</div>
                <div className="text-xl font-bold tabular-nums" data-testid="labor-cost">{fmtEuro(labor.cost)}</div>
                <div className="text-xs text-muted">{labor.uncosted.length ? `${labor.uncosted.length} ${labor.uncosted.length === 1 ? 'Person' : 'Personen'} ohne Kostensatz nicht enthalten` : `Stunden mal Kostensatz je Person${labor.surcharge >= 0.5 ? `, darin etwa ${fmtEuro(labor.surcharge)} Zuschläge` : ''}`}</div>
                {toFill.minutes > 0 && toFill.cost !== null && <div className="text-xs text-muted" data-testid="open-cost">offene Schichten: etwa {fmtEuro(toFill.cost)} zum Durchschnittssatz, nicht enthalten</div>}
              </div>
              <div className="min-w-[240px] flex-1">
                <div className="flex items-center justify-between text-xs uppercase tracking-wide text-muted">
                  <span>{department || budgetWeekly || !labor.budget ? 'Wochenbudget' : 'Budget der Abteilungen'}</span>
                  {department ? (
                    <Link className="normal-case underline" href={`/admin/kosten?w=${monday}`}>
                      unter „Kosten“ ändern
                    </Link>
                  ) : closed ? null : budgetInput === null ? (
                    <button className="normal-case underline" onClick={() => setBudgetInput(budgetWeekly ? fmtNumber(budgetWeekly) : '')} data-testid="budget-edit">
                      {budgetWeekly ? 'ändern' : 'festlegen'}
                    </button>
                  ) : (
                    <span className="flex items-center gap-1 normal-case">
                      <input className="input h-7 w-28 text-sm" inputMode="decimal" value={budgetInput} onChange={(e) => setBudgetInput(e.target.value)} placeholder="EUR" aria-label="Wochenbudget in Euro" data-testid="budget-input" />
                      <button className="btn-secondary btn-sm" onClick={saveBudget} disabled={busy !== null} data-testid="budget-save">
                        Speichern
                      </button>
                      <button className="btn-ghost btn-sm" onClick={() => setBudgetInput(null)} aria-label="Abbrechen">
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  )}
                </div>
                {labor.budget ? (
                  <>
                    <div className="mt-1 h-2.5 rounded-full bg-black/10 overflow-hidden" role="progressbar" aria-valuenow={Math.round((labor.utilization ?? 0) * 100)} aria-valuemin={0} aria-valuemax={100}>
                      <div className={clsx('h-full rounded-full', labor.status === 'over' ? 'bg-red-600' : labor.status === 'tight' ? 'bg-amber-500' : 'bg-emerald-600')} style={{ width: `${Math.min(100, Math.round((labor.utilization ?? 0) * 100))}%` }} />
                    </div>
                    <div className={clsx('mt-1 text-sm tabular-nums', labor.status === 'over' ? 'text-red-700 font-semibold' : 'text-muted')} data-testid="budget-status">
                      {fmtEuro(labor.cost)} von {fmtEuro(labor.budget)} · {budgetPercent(labor.cost, labor.budget)} · {labor.status === 'over' ? `${fmtEuro(Math.abs(labor.remaining ?? 0))} über Budget` : `${fmtEuro(labor.remaining ?? 0)} frei`}
                    </div>
                    {labor.status !== 'over' && withOpen > 0 && <div className="text-sm text-amber-800" data-testid="budget-open">Mit den offenen Schichten etwa {fmtEuro(withOpen)} über Budget</div>}
                  </>
                ) : (
                  <div className="mt-1 text-sm text-muted">
                    {!department && departments.some((d) => d.weeklyBudget)
                      ? 'Die Budgets der Abteilungen ergeben für diese Woche keine Summe, weil auch jemand ohne Abteilung oder aus einer Abteilung ohne Budget eingeplant ist. Ein Wochenbudget für den ganzen Betrieb gilt immer.'
                      : 'Noch kein Budget festgelegt. Mit Budget zeigt der Plan sofort, ob die Woche im Rahmen bleibt.'}
                  </div>
                )}
                {!department && (
                  <Link className="text-sm underline" href={`/admin/kosten?w=${monday}`}>
                    Plan und Ist vergleichen
                  </Link>
                )}
              </div>
            </>
          )}
        </div>
      </section>

      <div role="group" aria-label="Tag" className="grid grid-cols-7 gap-1 sm:hidden">
        {days.map((d, i) => {
          const planned = onDuty[i];
          const missing = open.filter((x) => x.date === d).length;
          const short = gaps.filter((g) => g.date === d).reduce((n, g) => n + g.missing, 0);
          return (
            <button key={d} aria-pressed={i === shownDay} aria-label={`${WEEKDAYS_SHORT[i]} ${fmtDate(d, { year: false })}, ${planned} im Dienst${missing ? `, ${missing} offen` : ''}${short ? `, ${short} zu wenig` : ''}${holidays[d] ? `, ${holidays[d].name}` : ''}`} onClick={() => setShownDay(i)} className={clsx('rounded-lg border py-1.5 text-center leading-tight tabular-nums', i === shownDay ? 'bg-brand text-brand-fg border-brand' : 'bg-white border-line', d === today && i !== shownDay && 'text-brand font-semibold')}>
              <span className="block text-xs">{WEEKDAYS_SHORT[i]}</span>
              <span className="block font-semibold">{Number(d.slice(8))}</span>
              <span className="block text-xs">
                {planned || '–'}
                {missing + short > 0 && <span className={clsx('font-semibold', i !== shownDay && 'text-red-700')}> +{missing + short}</span>}
              </span>
            </button>
          );
        })}
      </div>
      <div className="card overflow-x-auto">
        <table className="table max-lg:table-fixed sm:min-w-[700px] lg:min-w-[900px]">
          <thead>
            <tr>
              <th scope="col" className="w-[38%] sm:w-32 lg:w-44">Mitarbeiter:in</th>
              {days.map((d, i) => (
                <th key={d} scope="col" className={clsx('text-center', d === today && 'text-brand', i !== shownDay && 'max-sm:hidden')}>
                  {picked ? (
                    <button className="hover:underline" title="Alle Schichten dieses Tages wählen" onClick={() => pick([...open.filter((x) => x.date === d).map((x) => x.id), ...shifts.filter((x) => x.date === d && here(x) && users.some((u) => u.id === x.userId)).map((x) => x.id)])}>
                      {WEEKDAYS_SHORT[i]} {d.slice(8)}.{d.slice(5, 7)}.
                    </button>
                  ) : (
                    `${WEEKDAYS_SHORT[i]} ${d.slice(8)}.${d.slice(5, 7)}.`
                  )}
                  {holidays[d] && <span className="block text-xs font-normal text-amber-800 whitespace-normal [overflow-wrap:anywhere]">{holidays[d].name}</span>}
                </th>
              ))}
              <th scope="col" className="text-right max-lg:w-[5.25rem]">Σ</th>
            </tr>
          </thead>
          <tbody>
            <tr data-testid="open-shifts">
              <td>
                <div className="font-medium">Offene Schichten</div>
                <div className="text-xs text-muted">noch niemand eingeteilt</div>
                {!closed && !picked && fillable.length > 0 && (
                  <button className="text-xs underline text-left min-h-[1.75rem]" onClick={() => setFilling(true)} disabled={busy !== null}>
                    Automatisch besetzen
                  </button>
                )}
              </td>
              {days.map((d, i) => (
                <td key={d} className={clsx('align-top !p-1', d < today && 'bg-gray-50/60', i !== shownDay && 'max-sm:hidden')}>
                  <div className="space-y-1 min-h-[44px]">
                    {open
                      .filter((x) => x.date === d)
                      .map((x) => (
                        <button key={x.id} onClick={() => (picked ? pick([x.id]) : edit({ ...x }))} aria-pressed={picked ? picked.has(x.id) : undefined} className={clsx('w-full text-left rounded-lg px-2 py-1 text-xs border border-dashed border-red-400 bg-white text-red-800', picked?.has(x.id) && PICKED)}>
                          <div className="font-semibold tabular-nums">
                            {x.start}–{x.end}
                          </div>
                          <div>
                            {[!department && departments.find((k) => k.id === x.countsFor)?.name, where(x), namesOf(x.needs), x.asked > 0 && `${x.asked} gefragt${x.declined ? `, ${x.declined} abgesagt` : ''}`].filter(Boolean).join(' · ')}
                          </div>
                        </button>
                      ))}
                    {!picked && !closed && (
                      <button className="w-full rounded-lg border border-dashed border-line text-muted text-xs py-1 max-sm:py-2.5 hover:bg-black/5" onClick={() => edit({ ...fromTemplate(d), departmentId: department, count: 1 })} aria-label={`Offene Schicht hinzufügen: ${fmtDate(d, { year: false })}`}>
                        <Plus className="w-3 h-3 inline" />
                      </button>
                    )}
                  </div>
                </td>
              ))}
              <td className="text-right tabular-nums font-medium">{fmtH(open.reduce((sum, x) => sum + net(x), 0))}</td>
            </tr>
            {gaps.length > 0 && (
              <tr data-testid="staffing-gaps">
                <td>
                  <div className="font-medium">Es fehlt noch</div>
                  <div className="text-xs text-muted">laut Mindestbesetzung</div>
                  {!closed && !picked && (
                    <button className="text-xs underline text-left min-h-[1.75rem]" onClick={fillGaps} disabled={busy !== null}>
                      {busy === 'open' ? <Spinner /> : 'Alle als offene Schichten eintragen'}
                    </button>
                  )}
                </td>
                {days.map((d, i) => (
                  <td key={d} className={clsx('align-top !p-1', d < today && 'bg-gray-50/60', i !== shownDay && 'max-sm:hidden')}>
                    <div className="space-y-1">
                      {gaps
                        .filter((g) => g.date === d)
                        .map((g) => (
                          <button key={`${g.ruleId} ${g.start} ${g.end}`} onClick={() => editGap(d, g)} disabled={!!picked || closed} title="Als offene Schicht eintragen" className="w-full text-left rounded-lg px-2 py-1 text-xs border border-amber-300 bg-amber-50 text-amber-900 [overflow-wrap:anywhere]">
                            <div className="font-semibold tabular-nums">
                              {g.start}–{g.end}
                            </div>
                            <div>{[!department && staffedPlace(g.rule, staffed, projects), peopleText(g.missing, g.rule.qualification)].filter(Boolean).join(' · ')}</div>
                          </button>
                        ))}
                    </div>
                  </td>
                ))}
                <td />
              </tr>
            )}
            <PeopleRows closed={closed} users={users} days={days} today={today} shownDay={shownDay} shifts={shifts} outdated={outdated} absences={absences} availability={availability} duties={duties} qualifications={qualifications} held={held} totals={totals} whole={whole} here={here} costs={canSeeCost ? labor.perUser : null} picked={picked} where={where} edit={edit} add={add} showWishes={setWishesOf} pick={pick} />
            {guests.length > 0 && (
              <tr data-testid="guests">
                <td>
                  <div className="font-medium">Aus anderen Teams</div>
                  <div className="text-xs text-muted">plant ihre eigene Führungskraft</div>
                </td>
                {days.map((d, i) => (
                  <td key={d} className={clsx('align-top !p-1', d < today && 'bg-gray-50/60', i !== shownDay && 'max-sm:hidden')}>
                    <div className="space-y-1 min-h-[44px]">
                      {guests
                        .filter((g) => g.date === d)
                        .map((g) => (
                          <div key={g.id} className={clsx('rounded-lg px-2 py-1 text-xs border border-line [overflow-wrap:anywhere]', g.away && 'text-muted')}>
                            <div className="font-semibold">{g.name}</div>
                            <div className={clsx('tabular-nums', g.away && 'line-through')}>
                              {g.start}–{g.end}
                            </div>
                            <div>{g.away ? 'fällt aus' : where({ location: g.location, projectId: null })}</div>
                          </div>
                        ))}
                    </div>
                  </td>
                ))}
                <td className="text-right tabular-nums font-medium">{fmtH(guests.reduce((sum, g) => sum + (g.away ? 0 : net(g)), 0))}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {picked && (
        <div className="sticky bottom-20 lg:bottom-4 z-10 flex flex-wrap items-center gap-2 rounded-xl bg-brand-soft border border-brand/30 px-4 py-3" data-testid="picked">
          <p className="text-sm font-medium mr-auto" role="status">
            {chosen.length ? `${chosen.length === 1 ? 'Eine Schicht' : `${chosen.length} Schichten`} gewählt` : 'Schichten antippen. Ein Name oder Tag wählt alle auf einmal.'}
          </p>
          <button
            className="btn-primary btn-sm"
            onClick={() => {
              setMsg(null);
              setChanging(true);
            }}
            disabled={busy !== null || !chosen.length}
          >
            Ändern
          </button>
          <button className="btn-secondary btn-sm" onClick={() => confirm(chosen.length === 1 ? 'Diese Schicht entfernen?' : `Diese ${chosen.length} Schichten entfernen?`) && changePicked({ remove: true })} disabled={busy !== null || !chosen.length}>
            Entfernen
          </button>
          <button className="btn-ghost btn-sm" onClick={() => setPicked(null)}>
            Fertig
          </button>
        </div>
      )}
      {changing && <ChangeShifts count={chosen.length} projects={projects} busy={busy !== null} error={msg && !msg.ok ? msg.text : null} onSave={changePicked} onClose={() => {
        setChanging(false);
        setMsg((m) => (m?.ok ? m : null));
      }} />}
      <p className="text-xs text-muted">
        <Euro className="w-3 h-3 inline" /> Kosten und Budget sehen nur Admin und Inhaber, der Kostensatz steht in den Stammdaten der Person. Abwesenheiten erscheinen blau im Plan, Rufbereitschaft violett, Verfügbarkeiten strichliert. Ein Klick auf den Namen zeigt sie und trägt neue ein. <Badge tone="amber">Entwurf</Badge> nur für Vorgesetzte sichtbar · <Badge tone="brand">veröffentlicht</Badge> Mitarbeiter:innen sehen den Plan in der App und per Mail · ✓ als Ist übernommen. Vor dem Veröffentlichen prüft Fairhours 12 h/60 h, Pausen, 11 h Ruhezeit und die wöchentliche Ruhe (AZG §§ 9, 11, 12; ARG §§ 3, 4) und ob jemandem eine Qualifikation fehlt.
      </p>

      {editing && (
        <Sheet title={closed ? `${editing.removed ? 'Entfernte Schicht' : editing.userId ? 'Schicht' : 'Offene Schicht'}${editing.userId ? ` · ${everybody.find((u) => u.id === editing.userId)?.name}` : ''}` : `${editing.userId ? `${editing.removed ? 'Entfernte Schicht' : editing.id ? 'Schicht bearbeiten' : 'Schicht planen'} · ${everybody.find((u) => u.id === editing.userId)?.name}` : editing.id ? 'Offene Schicht' : 'Offene Schicht planen'}`} onClose={() => edit(null)}>
          <fieldset disabled={closed} className="space-y-3 min-w-0">
            {!closed && fitting.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {fitting.map((t) => (
                  <button key={t.id} className="btn-ghost btn-sm border border-line" onClick={() => setEditing({ ...editing, start: t.start, end: t.end, breakMinutes: t.breakMinutes, location: (t.location === places.standard && usual[editing.userId ?? '']) || t.location, second: t.second, ...(!(editing.id && !t.projectId) && { projectId: t.projectId }), ...(!(editing.id && !t.needs.length) && { needs: t.needs, needsChosen: true }) })}>
                    {t.name}
                  </button>
                ))}
              </div>
            )}
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <div className="max-sm:col-span-2">
                <Field label="Datum" htmlFor="ps-date">
                  <input id="ps-date" type="date" className="input" value={editing.date ?? ''} onChange={(e) => setEditing({ ...editing, date: e.target.value })} />
                </Field>
              </div>
              <Field label="Beginn" htmlFor="ps-start">
                <input id="ps-start" type="time" className="input" value={editing.start ?? ''} onChange={(e) => setEditing({ ...editing, start: e.target.value })} />
              </Field>
              <Field label="Ende" htmlFor="ps-end">
                <input id="ps-end" type="time" className="input" value={editing.end ?? ''} onChange={(e) => setEditing({ ...editing, end: e.target.value })} />
              </Field>
              <Field label="Pause (min)" htmlFor="ps-break">
                <input id="ps-break" type="number" className="input" value={editing.breakMinutes ?? 30} onChange={(e) => setEditing({ ...editing, breakMinutes: Number(e.target.value) })} />
              </Field>
              <Field label="Ort" htmlFor="ps-place">
                <PlaceSelect id="ps-place" value={editing.location ?? places.standard} onChange={(location) => setEditing({ ...editing, location })} />
              </Field>
              <div className="max-sm:col-span-2">
                <Field label="Projekt" htmlFor="ps-project">
                  <ProjectSelect id="ps-project" projects={projects} value={editing.projectId ?? null} onChange={(projectId) => setEditing({ ...editing, projectId })} />
                </Field>
              </div>
            </div>
            {!editing.id && <SecondPart id="ps-second" value={editing.second} first={{ location: editing.location ?? places.standard, projectId: editing.projectId ?? null }} projects={projects} onChange={(second) => setEditing({ ...editing, second })} />}
            {!editing.id && (
              <Field label="Auch an diesen Tagen">
                <div className="flex flex-wrap gap-1">
                  {days.map((d, i) => {
                    if (d === editing.date) return null;
                    const on = !!editing.also?.includes(d);
                    const abs = editing.userId ? absenceOn(absences, editing.userId, d) : undefined;
                    const away = abs?.status === 'approved' && !abs.halfDay;
                    return (
                      <button key={d} type="button" aria-pressed={on} onClick={() => setEditing({ ...editing, also: on ? editing.also!.filter((x) => x !== d) : [...(editing.also ?? []), d] })} className={clsx('btn-sm rounded-lg border', on ? 'bg-brand text-brand-fg border-brand' : 'border-line bg-white')}>
                        {WEEKDAYS_SHORT[i]} {Number(d.slice(8))}.{away && ' (abwesend)'}
                      </button>
                    );
                  })}
                </div>
              </Field>
            )}
            {!editing.id && editing.userId && users.length > 1 && (
              <details className="text-sm">
                <summary className="cursor-pointer font-medium py-1">Auch für andere Personen{editing.people?.length ? ` (${editing.people.length})` : ''}</summary>
                <div className="flex flex-wrap gap-1 mt-1" role="group" aria-label="Auch für andere Personen">
                  {users
                    .filter((u) => u.id !== editing.userId)
                    .map((u) => {
                      const on = !!editing.people?.includes(u.id);
                      const abs = editing.date ? absenceOn(absences, u.id, editing.date) : undefined;
                      const away = abs?.status === 'approved' && !abs.halfDay;
                      const busyThen = !away && shifts.some((x) => x.userId === u.id && x.date === editing.date);
                      return (
                        <button key={u.id} type="button" aria-pressed={on} onClick={() => setEditing({ ...editing, people: on ? editing.people!.filter((x) => x !== u.id) : [...(editing.people ?? []), u.id] })} className={clsx('btn-sm rounded-lg border', on ? 'bg-brand text-brand-fg border-brand' : 'border-line bg-white', !on && (away || busyThen) && 'text-muted')}>
                          {u.name}
                          {away ? ' (abwesend)' : busyThen ? ' (schon eingeteilt)' : ''}
                        </button>
                      );
                    })}
                </div>
              </details>
            )}
            {!editing.userId && (
              <div className="grid grid-cols-2 gap-2">
                {!editing.id && (
                  <Field label="Personen" htmlFor="ps-count">
                    <input id="ps-count" type="number" min={1} max={20} className="input" value={editing.count ?? 1} onChange={(e) => setEditing({ ...editing, count: e.target.value === '' ? '' : Math.min(20, Math.max(1, Math.round(Number(e.target.value)) || 1)) })} />
                  </Field>
                )}
                {departments.length > 0 && (
                  <Field label="Abteilung" htmlFor="ps-dep">
                    <select id="ps-dep" className="input" value={editing.departmentId ?? ''} onChange={(e) => setEditing({ ...editing, departmentId: e.target.value || null })}>
                      <option value="">Alle</option>
                      {departments.map((d) => (
                        <option key={d.id} value={d.id}>
                          {d.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
            )}
            <Needs all={qualifications} value={editing.needs ?? []} onChange={(needs) => setEditing({ ...editing, needs, needsChosen: true })} />
            {lacks.length > 0 && <p className="text-sm text-red-700" data-testid="lacks">{lacks.join(' ')}</p>}
            <Field label="Notiz" htmlFor="ps-note">
              <input id="ps-note" className="input" value={editing.note ?? ''} onChange={(e) => setEditing({ ...editing, note: e.target.value })} placeholder="optional, z. B. Messe Wien" />
            </Field>
            <p className="text-xs text-muted">Netto {fmtH(net({ start: editing.start ?? '00:00', end: editing.end ?? '00:00', breakMinutes: Number(editing.breakMinutes ?? 0) }) + (editing.second?.start && editing.second.end && !editing.id ? net(editing.second) : 0))}{!closed && ' · '}{closed ? null : !editing.userId ? 'Offene Schichten sehen nur Vorgesetzte und die Personen, die du fragst.' : editing.removed || editing.changed || editing.status === 'published' ? 'Änderungen sieht die Person erst, wenn die Woche wieder veröffentlicht wird.' : 'Nach dem Speichern ist die Schicht ein Entwurf, bis die Woche veröffentlicht wird.'}</p>
            {!closed && editing.id && !editing.removed && !editing.adopted && (editing.date ?? '') >= addDays(today, -1) && (
              <button
                className="btn-secondary w-full"
                onClick={() => {
                  setReplacing(editing.id!);
                  setEditing(null);
                }}
                disabled={busy !== null}
              >
                {editing.userId ? 'Ersatz finden' : 'Jemanden finden'}
              </button>
            )}
            {msg && !msg.ok && <p role="alert" className="text-sm text-red-700">{msg.text}</p>}
            {!closed && (
              <div className="flex gap-2">
                <button className="btn-primary flex-1" onClick={save} disabled={busy !== null}>
                  {busy === 'upsert' ? <Spinner /> : editing.removed ? 'Wieder aufnehmen' : 'Speichern'}
                </button>
                {editing.id && !editing.removed && (
                  <button aria-label="Schicht entfernen" className="btn-ghost text-red-700" onClick={() => remove(editing.id!)} disabled={busy !== null}>
                    <Trash2 className="w-4 h-4" />
                  </button>
                )}
              </div>
            )}
          </fieldset>
        </Sheet>
      )}

      {ahead !== null && (
        <Sheet title="Diese Woche weiter kopieren" onClose={() => setAhead(null)}>
          <form
            className="space-y-3"
            onSubmit={(e) => {
              e.preventDefault();
              const { times, every } = ahead;
              const where = every === 1 ? (times === 1 ? 'in die nächste Woche' : `in die nächsten ${times} Wochen`) : times === 1 ? `in die Woche ab ${fmtDate(addDays(monday, 7 * every))}` : `in ${times} Wochen (${EVERY[every]})`;
              copy(monday, Array.from({ length: times }, (_, i) => addDays(monday, 7 * every * (i + 1))), where);
            }}
          >
            <Field label="Wie oft?" htmlFor="ahead-every">
              <select id="ahead-every" className="input" value={ahead.every} onChange={(e) => setAhead({ ...ahead, every: Number(e.target.value) })}>
                {Object.entries(EVERY).map(([n, name]) => (
                  <option key={n} value={n}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
            {ahead.every > 1 && <p className="text-sm text-muted">Für einen Wechsel, etwa Woche A und Woche B: hier diese Woche kopieren, danach in der nächsten Woche dasselbe machen.</p>}
            <Field label={ahead.every === 1 ? 'In wie viele Wochen danach?' : 'Wie viele Male?'} htmlFor="ahead">
              <select id="ahead" className="input" value={ahead.times} onChange={(e) => setAhead({ ...ahead, times: Number(e.target.value) })}>
                {[1, 2, 3, 4, 5, 6, 7, 8, 12].map((n) => (
                  <option key={n} value={n}>
                    {n === 1 && ahead.every === 1 ? 'nur die nächste' : n} (bis {fmtDate(addDays(monday, 7 * ahead.every * n + 6))})
                  </option>
                ))}
              </select>
            </Field>
            <p className="text-sm text-muted">Alles kommt als Entwurf in den Plan. Was dort schon steht, bleibt. An Feiertagen und für Abwesende wird nichts eingetragen, das kannst du danach mit einem Klick ergänzen.</p>
            {msg && !msg.ok && <p role="alert" className="text-sm text-red-700">{msg.text}</p>}
            <button className="btn-primary w-full" disabled={busy !== null}>
              {busy === 'copy' ? <Spinner /> : 'Kopieren'}
            </button>
          </form>
        </Sheet>
      )}

      {replacing && (
        <Replacement
          key={replacing}
          shiftId={replacing}
          onClose={async (done) => {
            setReplacing(null);
            if (done) {
              await changed();
              setMsg({ ok: true, text: done });
            }
            // a reload must not open it again
            if (replace) router.replace(`/admin/dienstplan?w=${monday}${department ? `&abt=${department}` : ''}`, { scroll: false });
          }}
        />
      )}

      {wishesOf && (
        <Sheet title={`Verfügbarkeit von ${users.find((u) => u.id === wishesOf)?.name}`} onClose={() => setWishesOf(null)}>
          <AvailabilityEditor items={availability[wishesOf] ?? []} today={today} userId={wishesOf} />
          <p className="text-xs text-muted mt-3">Hier steht, was in dieser Woche gilt. Wer die App verwendet, trägt es unter „Verfügbarkeit“ selbst ein.</p>
        </Sheet>
      )}

      {staffingOpen && <Staffing rules={staffing} qualifications={qualifications} departments={staffed} department={department} projects={projects} onClose={() => setStaffingOpen(false)} />}

      {filling && <FillShifts monday={monday} shifts={fillable} of={department ? users.filter((u) => u.departmentId === department).map((u) => u.id) : null} onDone={filled} onClose={() => setFilling(false)} />}

      {newTpl && (
        <Sheet title="Schichtvorlage" onClose={() => editTemplate(null)}>
          <div className="space-y-3">
            <Field label="Name" htmlFor="pt-name">
              <input id="pt-name" className="input" value={newTpl.name ?? ''} onChange={(e) => setNewTpl({ ...newTpl, name: e.target.value })} placeholder="z. B. Frühdienst" />
            </Field>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <Field label="Beginn" htmlFor="pt-start">
                <input id="pt-start" type="time" className="input" value={newTpl.start ?? ''} onChange={(e) => setNewTpl({ ...newTpl, start: e.target.value })} />
              </Field>
              <Field label="Ende" htmlFor="pt-end">
                <input id="pt-end" type="time" className="input" value={newTpl.end ?? ''} onChange={(e) => setNewTpl({ ...newTpl, end: e.target.value })} />
              </Field>
              <Field label="Pause (min)" htmlFor="pt-break">
                <input id="pt-break" type="number" className="input" value={newTpl.breakMinutes ?? 30} onChange={(e) => setNewTpl({ ...newTpl, breakMinutes: Number(e.target.value) })} />
              </Field>
            </div>
            <Field label="Ort" htmlFor="pt-place">
              <PlaceSelect id="pt-place" value={newTpl.location ?? places.standard} onChange={(location) => setNewTpl({ ...newTpl, location })} />
            </Field>
            {projects.length > 0 && (
              <Field label="Projekt" htmlFor="pt-project">
                <ProjectSelect id="pt-project" projects={projects} value={newTpl.projectId ?? null} onChange={(projectId) => setNewTpl({ ...newTpl, projectId })} />
              </Field>
            )}
            <SecondPart id="pt-second" value={newTpl.second} first={{ location: newTpl.location ?? places.standard, projectId: newTpl.projectId ?? null }} projects={projects} onChange={(second) => setNewTpl({ ...newTpl, second })} />
            <Needs all={qualifications} value={newTpl.needs ?? []} onChange={(needs) => setNewTpl({ ...newTpl, needs })} />
            {msg && !msg.ok && <p role="alert" className="text-sm text-red-700">{msg.text}</p>}
            <div className="flex gap-2">
              <button className="btn-primary flex-1" onClick={saveTemplate} disabled={busy !== null}>
                Speichern
              </button>
              <button className="btn-ghost" onClick={() => editTemplate(null)}>
                Abbrechen
              </button>
            </div>
          </div>
        </Sheet>
      )}
    </div>
  );
}
