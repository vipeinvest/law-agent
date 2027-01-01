'use client';
import { useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { AVERAGING, AVERAGING_HINT, averagingMinutes, describeContract, vacationFor, weekDaysOf } from '@/domain/contract';
import { dayTexts, readDays, type DayTexts } from '@/domain/day-hours';
import { readTurn, turnTexts, type TurnTexts } from '@/domain/two-weeks';
import { formatHoursInput, parseHours } from '@/domain/hours';
import type { WeekGroup } from '@/lib/change-hours';
import { fmtDate, fmtH, WEEKDAYS_SHORT } from '@/lib/format';
import { DayHoursFields, dayHoursProblem } from '@/components/DayHoursFields';
import { TwoWeeksFields, turnProblem } from '@/components/TwoWeeksFields';
import { HoursInput } from '@/components/HourInputs';
import { Card, Field, Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

const persons = (n: number) => (n === 1 ? '1 Person' : `${n} Personen`);
const NO_AVERAGE = 'hat Gleitzeit oder Arbeitsbereitschaft, dazu passt keine Durchrechnung';

function ChangeHoursOpen({ groups, from, min, max, today }: { groups: WeekGroup[]; from: string; min: string; max: string; today: string }) {
  const router = useRouter();
  const [week, setWeek] = useState(groups[0].week);
  const [day, setDay] = useState(from);
  const [done, setDone] = useState<{ text: string; notTold: string[] } | null>(null);
  /** Kept here: people who can no longer be changed make the form begin anew. */
  const [error, setError] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const inRange = day >= min && day <= max;
  const group = groups.find((g) => g.week === week) ?? groups[0];

  return (
    <div className="space-y-4">
      {done && (
        <div role="status" className="text-sm rounded-lg p-3 bg-emerald-50 text-emerald-900 [overflow-wrap:anywhere]">
          <p>{done.text}</p>
          {done.notTold.length > 0 && <p className="mt-1">Keine E-Mail ging an: {done.notTold.join(', ')}. Bitte selbst Bescheid geben.</p>}
        </div>
      )}
      <Card>
        <div className="space-y-4">
          <Field label="Die neue Arbeitszeit gilt ab" htmlFor="h-from" hint={!inRange ? `Möglich ist ein Tag von ${fmtDate(min)} bis ${fmtDate(max)}.` : day < today ? 'Der Tag liegt in der Vergangenheit: Das Soll ändert sich auch für die Tage seither.' : undefined}>
            <input
              id="h-from"
              type="date"
              className="input"
              min={min}
              max={max}
              value={day}
              onChange={(e) => {
                setDay(e.target.value);
                setError(null);
                // who can be changed depends on the day
                if (e.target.value >= min && e.target.value <= max) router.replace(`/admin/mitarbeiter/arbeitszeit?ab=${e.target.value}`, { scroll: false });
              }}
            />
          </Field>
          <fieldset>
            <legend className="label">Wer arbeitet bisher wie lange?</legend>
            <div className="rounded-lg border border-line divide-y divide-line">
              {groups.map((g) => (
                <label key={g.week} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                  <input type="radio" name="week" className="mt-1" checked={g.week === group.week} onChange={() => { setWeek(g.week); setError(null); }} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {g.text}
                    {g.now && <span className="block text-xs text-muted">{g.now}</span>}
                  </span>
                  <span className="text-muted shrink-0">{persons(g.people.length)}</span>
                </label>
              ))}
            </div>
          </fieldset>
        </div>
      </Card>
      <NewHours
        // another group begins anew, with those who can be changed
        key={`${group.week} ${round}`}
        group={group}
        from={from}
        waiting={day !== from || !inRange}
        error={error}
        setError={setError}
        onDone={(text, notTold) => {
          setDone({ text, notTold });
          setRound(round + 1);
          router.refresh();
          window.scrollTo({ top: 0 });
        }}
      />
    </div>
  );
}

function NewHours({ group, from, waiting, error, setError, onDone }: { group: WeekGroup; from: string; waiting: boolean; error: string | null; setError: (text: string | null) => void; onDone: (text: string, notTold: string[]) => void }) {
  const router = useRouter();
  const [weekly, setWeekly] = useState(formatHoursInput(group.weeklyMinutes));
  const [workDays, setWorkDays] = useState(group.workDays);
  const [days, setDays] = useState<DayTexts | null>(dayTexts(group.usual ?? group.dayHours));
  const [turn, setTurn] = useState<TurnTexts | null>(group.weeks ? turnTexts(group.weeks) : null);
  const weeks = (turn && readTurn(turn).weeks) ?? undefined;
  /** Longest normal week as typed; null: nothing is averaged. */
  const [averaging, setAveraging] = useState(group.averaging ? formatHoursInput(group.averaging) : null);
  /** Everybody who can be changed on that day but these. */
  const [without, setWithout] = useState<Set<string>>(new Set());
  const [tell, setTell] = useState(true);
  const [busy, setBusy] = useState(false);

  const weeklyMinutes = parseHours(weekly);
  const next = weeklyMinutes === null ? null : { weeklyMinutes, workDays, dailyPattern: !group.byRoster && !turn && days ? readDays(workDays, days).hours : undefined, weeks, averagingWeekMinutes: (averaging && averagingMinutes(averaging)) || undefined, gleitzeit: false, allIn: false, ...(group.byRoster && { targetMode: 'plan' as const }) };
  const text = next && describeContract(next);
  const vacation = (n: number) => vacationFor(n, group.days, weekDaysOf({ workDays, weeks }));
  const show = (n: number) => String(n).replace('.', ',');
  const people = group.people.map((p) => (!p.why && p.ownLimits && averaging !== null ? { ...p, why: NO_AVERAGE } : p));
  const all = people.filter((p) => !p.why).map((p) => p.id);
  const chosen = all.filter((id) => !without.has(id));

  function changeTurn(texts: TurnTexts | null) {
    setTurn(texts);
    setDays(null);
    const read = texts && readTurn(texts);
    if (!read?.weeks) return;
    setWeekly(formatHoursInput(read.weeklyMinutes));
    setWorkDays(read.workDays);
  }

  function refuse(id: string, message: string) {
    setError(message);
    document.getElementById(id)?.focus();
  }

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!weeklyMinutes || weeklyMinutes > 3600) return refuse('h-week', 'Bitte bei „Wochenstunden“ eine Zahl bis 60 angeben, z. B. 38,5.');
    if (!workDays.length) return refuse('h-day-1', 'Bitte mindestens einen Arbeitstag wählen.');
    const wrong = group.byRoster ? null : turn ? turnProblem('h-turn', turn) : dayHoursProblem('h-days', workDays, weeklyMinutes, days);
    if (wrong) return refuse(wrong.field, wrong.text);
    if (averaging !== null && !averagingMinutes(averaging)) return refuse('h-averaging', 'Bitte bei „Normale Woche bis“ eine Zahl von 38 bis 50 angeben, z. B. 45.');
    if (text === group.text && !(weeks && group.weeks && weeks.since !== group.weeks.since)) return refuse('h-week', 'Die Arbeitszeit ist gleich wie bisher. Bitte Stunden oder Tage ändern.');
    if (!chosen.length) return setError('Bitte mindestens eine Person auswählen.');
    setBusy(true);
    setError(null);
    const r = await fetch('/api/admin/hours', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ from, week: group.week, ids: chosen, weeklyMinutes, workDays, dayHours: next?.dailyPattern ?? null, weeks, averaging: averaging && averagingMinutes(averaging), tell }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) {
      setError(d?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.');
      if (r?.status === 409 || r?.status === 404) router.refresh();
      return;
    }
    onDone(`Ab ${fmtDate(from)} gilt für ${persons(d.changed)}: ${text}.`, d.notTold);
  }

  return (
    <form onSubmit={save}>
      <Card title="Neue Arbeitszeit">
        <div className="space-y-4">
          <Field label="Wochenstunden" htmlFor="h-week" hint="Mehr oder weniger Stunden müssen mit jeder Person vereinbart sein, außer Gesetz oder Kollektivvertrag ändern sie.">
            {turn ? <p id="h-week" tabIndex={-1}>{weeklyMinutes !== null && fmtH(weeklyMinutes)} im Schnitt</p> : <HoursInput id="h-week" value={weekly} onChange={setWeekly} />}
          </Field>
          <Field label="Arbeitstage">
            {!turn && <div className="flex gap-1 flex-wrap">
              {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                <button
                  type="button"
                  key={d}
                  id={`h-day-${d}`}
                  aria-pressed={workDays.includes(d)}
                  className={`btn btn-sm ${workDays.includes(d) ? 'btn-secondary' : 'btn-ghost border border-line'}`}
                  onClick={() => setWorkDays(workDays.includes(d) ? workDays.filter((x) => x !== d) : [...workDays, d].sort())}
                >
                  {WEEKDAYS_SHORT[d - 1]}
                </button>
              ))}
            </div>}
            {!group.byRoster && !turn && <DayHoursFields id="h-days" workDays={workDays} weeklyMinutes={weeklyMinutes} value={days} onChange={setDays} />}
            {!group.byRoster && <TwoWeeksFields id="h-turn" workDays={workDays} weeklyMinutes={weeklyMinutes} day={from} value={turn} onChange={changeTurn} />}
          </Field>
          <div className="space-y-2">
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" className="mt-1" checked={averaging !== null} onChange={(e) => setAveraging(e.target.checked ? formatHoursInput(AVERAGING.usual) : null)} />
              <span>Durchrechnung: lange und kurze Wochen gleichen sich aus, z. B. in der Saison (§ 4 AZG)</span>
            </label>
            {averaging !== null && (
              <Field label="Normale Woche bis (Stunden)" htmlFor="h-averaging" hint={AVERAGING_HINT}>
                <HoursInput id="h-averaging" value={averaging} onChange={setAveraging} />
              </Field>
            )}
          </div>
          {group.usual && <p className="text-xs text-muted">Vorgeschlagen sind die Stunden aus den Einstellungen, wie bei neuen Personen.</p>}
          <fieldset>
            <legend className="label">Für wen?</legend>
            <div className="rounded-lg border border-line divide-y divide-line max-h-72 overflow-y-auto" data-testid="hours-people">
              {all.length > 1 && (
                <label className="flex items-center gap-3 px-3 py-2.5 text-sm font-medium">
                  <input type="checkbox" checked={chosen.length === all.length} onChange={(e) => setWithout(new Set(e.target.checked ? [] : all))} /> Alle
                </label>
              )}
              {people.map((p) => (
                <label key={p.id} className="flex items-start gap-3 px-3 py-2.5 text-sm">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={!!p.why}
                    checked={chosen.includes(p.id)}
                    onChange={(e) => {
                      const now = new Set(without);
                      if (e.target.checked) now.delete(p.id);
                      else now.add(p.id);
                      setWithout(now);
                    }}
                  />
                  <span className="min-w-0 [overflow-wrap:anywhere]">
                    {p.name}
                    {p.why && (
                      <span className="block text-xs text-muted">
                        {p.why}
                        {p.alone && (
                          <>
                            ,{' '}
                            <Link href={`/admin/mitarbeiter/${p.id}?tab=stammdaten`} className="underline">
                              einzeln ändern
                            </Link>
                          </>
                        )}
                      </span>
                    )}
                    {!p.why && workDays.length > 0 && vacation(p.vacation) !== p.vacation && (
                      <span className="block text-xs text-muted">
                        Urlaub: {show(vacation(p.vacation))} statt {show(p.vacation)} Tage im Jahr
                      </span>
                    )}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          {workDays.length > 0 && weekDaysOf({ workDays, weeks }) !== group.days && (
            <p className="text-xs text-muted">Mit anderen Arbeitstagen bleibt der Urlaub gleich viele Wochen lang. Das Urlaubskonto rechnet mit dem neuen Anspruch ab 1. Jänner {from.endsWith('-01-01') ? from.slice(0, 4) : Number(from.slice(0, 4)) + 1}. Tage, die davor noch offen sind, bitte bei jeder Person im Reiter „Urlaub“ anpassen.</p>
          )}
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={tell} onChange={(e) => setTell(e.target.checked)} />
            <span>
              Per E-Mail verständigen, in der Sprache der Person
              <span className="block text-xs text-muted">Teilst du die Arbeitszeit anders ein, muss das mindestens zwei Wochen vorher bekannt sein (§ 19c AZG).</span>
            </span>
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <button className="btn-primary w-full sm:w-auto" disabled={busy || waiting || !chosen.length}>
            {busy ? <Spinner /> : `Für ${persons(chosen.length)} ändern`}
          </button>
        </div>
      </Card>
    </form>
  );
}

export const ChangeHours = whileOpen(ChangeHoursOpen);
