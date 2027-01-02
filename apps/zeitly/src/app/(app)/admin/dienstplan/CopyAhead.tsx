'use client';
import { useState } from 'react';
import { Field, Spinner } from '@/components/ui';
import { Sheet } from '@/components/Sheet';
import { absenceOn, type AbsenceLike } from '@/domain/budget';
import { groupsInWeek, inTurn, ownDays, type WeekShift } from '@/domain/shift-turn';
import { addDays, isoWeekKey } from '@/domain/time';
import { fmtDate } from '@/lib/format';

const EVERY: Record<number, string> = { 1: 'jede Woche', 2: 'jede zweite Woche', 3: 'jede dritte Woche', 4: 'jede vierte Woche' };
/** By the Monday of a week: whose shifts of this one somebody gets there; part-time people only those of their days. */
export type Turn = { as: Record<string, Record<string, string>>; only: Record<string, string[]> };
interface Props {
  monday: string;
  shifts: WeekShift[];
  users: Array<{ id: string; name: string; youth: boolean; weeklyMinutes: number }>;
  absences: AbsenceLike[];
  busy: boolean;
  error: string | null;
  onCopy: (weeks: string[], where: string, turn?: Turn) => void;
  onClose: () => void;
}

/** This week, copied to those after it: as it is, or with early, late and night in turn. */
export function CopyAhead({ monday, shifts, users, absences, busy, error, onCopy, onClose }: Props) {
  const [times, setTimes] = useState(1);
  const [every, setEvery] = useState(1);
  const [turning, setTurning] = useState(false);
  const [all] = useState(() => groupsInWeek(shifts, { weekly: Object.fromEntries(users.map((u) => [u.id, u.weeklyMinutes])), away: (id, date) => ((a) => a?.status === 'approved' && !a.halfDay)(absenceOn(absences, id, date)) }));
  const keyOf = (g: (typeof all)[number]) => `${g.start} ${g.people[0]}`;
  const [chosen, setChosen] = useState(() => new Set(all.filter((g) => g.follows).map(keyOf)));
  const [back, setBack] = useState(false);
  const [noNight, setNoNight] = useState(() => new Set(users.filter((u) => u.youth).map((u) => u.id)));

  const groups = all.filter((g) => chosen.has(keyOf(g)));
  const nameOf = (id: string) => users.find((u) => u.id === id)?.name ?? '';
  const people = groups.flatMap((g) => g.people);
  const partTime = Object.keys(ownDays(groups)).map(nameOf);
  const atNight = groups.some((g) => g.night);
  const turnOf = (week: number) => inTurn(groups, week, { back, noNight: atNight ? noNight : undefined });
  const step = turning ? 1 : every;
  const weeks = Array.from({ length: times }, (_, i) => addDays(monday, 7 * step * (i + 1)));
  const toggle = (set: Set<string>, key: string, on: boolean) => new Set(on ? [...set, key] : [...set].filter((k) => k !== key));

  // those who go the same way, for as many weeks as it takes to come round
  const ways = new Map<string, string[]>();
  if (turning && groups.length > 1) {
    const turns = weeks.slice(0, groups.length).map((_, i) => turnOf(i + 1));
    const startOf = (id: string) => groups.find((g) => g.people.includes(id))!.start;
    for (const id of people) {
      const way = turns.map((t, i) => `KW ${Number(isoWeekKey(weeks[i]).slice(-2))} ab ${startOf(t[id] ?? id)}`).join(', ');
      ways.set(way, [...(ways.get(way) ?? []), nameOf(id)]);
    }
  }

  function submit() {
    if (turning) return onCopy(weeks, times === 1 ? 'mit Schichtwechsel in die nächste Woche' : `mit Schichtwechsel in die nächsten ${times} Wochen`, { as: Object.fromEntries(weeks.map((w, i) => [w, turnOf(i + 1)])), only: ownDays(groups) });
    onCopy(weeks, every === 1 ? (times === 1 ? 'in die nächste Woche' : `in die nächsten ${times} Wochen`) : times === 1 ? `in die Woche ab ${fmtDate(weeks[0])}` : `in ${times} Wochen (${EVERY[every]})`);
  }

  return (
    <Sheet title="Diese Woche weiter kopieren" onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {all.length > 1 && (
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="w-5 h-5 shrink-0 accent-brand" checked={turning} onChange={(e) => setTurning(e.target.checked)} />
            <span>
              Schichten wechseln von Woche zu Woche
              <span className="block text-muted">Früh, spät und nachts im Wechsel: Jede Gruppe bekommt jede Woche die nächste Schicht.</span>
            </span>
          </label>
        )}
        {turning ? (
          <>
            <fieldset className="space-y-2">
              <legend className="label">Wer wechselt?</legend>
              {all.map((g) => (
                <label key={keyOf(g)} className="flex items-start gap-2 text-sm">
                  <input type="checkbox" className="w-5 h-5 shrink-0 accent-brand" checked={chosen.has(keyOf(g))} onChange={(e) => setChosen(toggle(chosen, keyOf(g), e.target.checked))} />
                  <span>
                    <span className="tabular-nums">
                      {g.start}–{g.end}
                    </span>{' '}
                    <span className="text-muted">{g.people.map(nameOf).join(', ')}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            {groups.length > 2 && (
              <Field label="In welcher Reihenfolge?" htmlFor="ahead-order">
                <select id="ahead-order" className="input" value={back ? 'back' : 'on'} onChange={(e) => setBack(e.target.value === 'back')}>
                  <option value="on">{[...groups.map((g) => g.start), groups[0].start].join(' → ')}</option>
                  <option value="back">{[...groups.map((g) => g.start).reverse(), groups[groups.length - 1].start].join(' → ')}</option>
                </select>
              </Field>
            )}
            {atNight && groups.length > 2 && (
              <fieldset>
                <legend className="label">Wer arbeitet nie nachts?</legend>
                <div className="flex flex-wrap gap-x-4 gap-y-2">
                  {people.map((id) => (
                    <label key={id} className="flex items-center gap-2 text-sm">
                      <input type="checkbox" className="w-5 h-5 shrink-0 accent-brand" checked={noNight.has(id)} onChange={(e) => setNoNight(toggle(noNight, id, e.target.checked))} />
                      {nameOf(id)}
                    </label>
                  ))}
                </div>
              </fieldset>
            )}
          </>
        ) : (
          <Field label="Wie oft?" htmlFor="ahead-every">
            <select id="ahead-every" className="input" value={every} onChange={(e) => setEvery(Number(e.target.value))}>
              {Object.entries(EVERY).map(([n, name]) => (
                <option key={n} value={n}>
                  {name}
                </option>
              ))}
            </select>
          </Field>
        )}
        {!turning && every > 1 && <p className="text-sm text-muted">Für einen Wechsel, etwa Woche A und Woche B: hier diese Woche kopieren, danach in der nächsten Woche dasselbe machen.</p>}
        <Field label={step === 1 ? 'In wie viele Wochen danach?' : 'Wie viele Male?'} htmlFor="ahead">
          <select id="ahead" className="input" value={times} onChange={(e) => setTimes(Number(e.target.value))}>
            {[1, 2, 3, 4, 5, 6, 7, 8, 12].map((n) => (
              <option key={n} value={n}>
                {n === 1 && step === 1 ? 'nur die nächste' : n} (bis {fmtDate(addDays(monday, 7 * step * n + 6))})
              </option>
            ))}
          </select>
        </Field>
        {ways.size > 0 && (
          <ul data-testid="ways" className="rounded-lg bg-blue-50 text-blue-900 text-sm p-3 space-y-1">
            {[...ways].map(([way, names]) => (
              <li key={way}>
                <span className="font-medium">{names.join(', ')}:</span> {way}
              </li>
            ))}
            {times > groups.length && <li>Danach geht es so weiter.</li>}
            {partTime.length > 0 && <li>{partTime.join(', ')}: nur an den Wochentagen dieser Woche, wegen der Teilzeit.</li>}
          </ul>
        )}
        <p className="text-sm text-muted">
          Alles kommt als Entwurf in den Plan. {turning ? 'Wer an einem Tag dort schon eine Schicht hat, behält sie.' : 'Was dort schon steht, bleibt.'} An Feiertagen und für Abwesende wird nichts eingetragen, das kannst du danach mit einem Klick ergänzen.
        </p>
        {error && (
          <p role="alert" className="text-sm text-red-700">
            {error}
          </p>
        )}
        {turning && groups.length < 2 && <p className="text-sm text-muted">Für einen Wechsel braucht es mindestens zwei Schichten.</p>}
        <button className="btn-primary w-full" disabled={busy || (turning && groups.length < 2)}>
          {busy ? <Spinner /> : 'Kopieren'}
        </button>
      </form>
    </Sheet>
  );
}
