'use client';
import { weekStart } from '@/domain/time';
import { beginTurn, isFirst, readTurn, startWith, type TurnTexts } from '@/domain/two-weeks';
import { fmtDate, fmtH, WEEKDAYS_SHORT } from '@/lib/format';

const NAMES = { first: 'Erste Woche', second: 'Zweite Woche' } as const;

/** Two weeks in turn, such as every other Friday off. `value` is null while every week is the same; `day` is one from which on it matters. */
export function TwoWeeksFields({ id, workDays, weeklyMinutes, day, value, onChange }: { id: string; workDays: number[]; weeklyMinutes: number | null; day: string; value: TurnTexts | null; onChange: (value: TurnTexts | null) => void }) {
  const read = value && readTurn(value);
  return (
    <div className="mt-2 text-sm">
      <label className="flex items-center gap-2 min-h-[2.75rem] sm:min-h-0">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? beginTurn(workDays, weeklyMinutes, day) : null)} /> Jede zweite Woche ist anders, z. B. jeder zweite Freitag frei
      </label>
      {value && read && (
        <div className="mt-2 space-y-3" data-testid={id}>
          {(['first', 'second'] as const).map((w) => (
            <fieldset key={w}>
              <legend className="font-medium">
                {NAMES[w]}
                {read[w] > 0 && <span className="font-normal text-muted">: {fmtH(read[w])}</span>}
              </legend>
              <div className="grid grid-cols-4 sm:grid-cols-7 gap-2 mt-1">
                {WEEKDAYS_SHORT.map((name, i) => (
                  <label key={name} className="text-xs text-muted">
                    {name}
                    <input id={`${id}-${w}-${i + 1}`} className="input px-2 tabular-nums" inputMode="decimal" autoComplete="off" placeholder="frei" aria-invalid={read.wrong === w && read.day === i + 1} value={value[w][i + 1] ?? ''} onChange={(e) => onChange({ ...value, [w]: { ...value[w], [i + 1]: e.target.value } })} />
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          <label className="flex flex-wrap items-center gap-2">
            Die Woche ab Montag, {fmtDate(weekStart(day))} ist die
            <select id={`${id}-now`} className="input !w-auto" value={isFirst(value, day) ? 'first' : 'second'} onChange={(e) => onChange(startWith(value, day, e.target.value === 'first'))}>
              <option value="first">erste Woche</option>
              <option value="second">zweite Woche</option>
            </select>
          </label>
          <p className={read.wrong ? 'text-amber-800' : 'text-muted'} aria-live="polite">
            {turnProblem(id, value)?.text ?? `Im Schnitt ${fmtH(read.weeklyMinutes)} in der Woche. Ohne Gleitzeit beginnen Überstunden in der langen Woche entsprechend später und in der kurzen früher.`}
          </p>
          {Math.max(read.first, read.second) > 2400 && <p className="text-xs text-muted">Mehr als 40 Stunden in der langen Woche ohne Überstunden muss der Kollektivvertrag erlauben (§ 4 AZG), wie am Bau.</p>}
        </div>
      )}
    </div>
  );
}

/** Message for the field that does not fit, or null when both weeks can be read. */
export function turnProblem(id: string, value: TurnTexts): { field: string; text: string } | null {
  const { wrong, day } = readTurn(value);
  if (!wrong) return null;
  return { field: `${id}-${wrong}-${day ?? 1}`, text: day ? `${NAMES[wrong]}: Bitte für ${WEEKDAYS_SHORT[day - 1]} Stunden bis 12 angeben, z. B. 8,5 oder 8:30. An freien Tagen bleibt das Feld leer.` : `${NAMES[wrong]}: Bitte mindestens einen Arbeitstag eintragen.` };
}
