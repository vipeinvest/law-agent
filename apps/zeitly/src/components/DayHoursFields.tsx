'use client';
import { firstDayTexts, readDays, restOfWeek, type DayTexts } from '@/domain/day-hours';
import { formatHoursInput } from '@/domain/hours';
import { fmtH, WEEKDAYS_SHORT } from '@/lib/format';

/** Hours for each weekday, for weeks with a short Friday. `value` is null while all days are equally long. */
export function DayHoursFields({ id, workDays, weeklyMinutes, value, onChange }: { id: string; workDays: number[]; /** null while the field is not readable */ weeklyMinutes: number | null; value: DayTexts | null; onChange: (value: DayTexts | null) => void }) {
  const { hours, sum, wrong } = readDays(workDays, value ?? {});
  const last = workDays[workDays.length - 1];
  const rest = value && weeklyMinutes ? restOfWeek(workDays, value, weeklyMinutes) : null;
  const long = Object.values(hours).some((m) => m! > 480);
  return (
    <div className="mt-2 text-sm">
      <label className="flex items-center gap-2 min-h-[2.75rem] sm:min-h-0">
        <input type="checkbox" checked={!!value} onChange={(e) => onChange(e.target.checked ? firstDayTexts(workDays, weeklyMinutes) : null)} /> Die Tage sind verschieden lang, z. B. kurzer Freitag
      </label>
      {value && workDays.length > 0 && (
        <fieldset className="mt-2" data-testid={id}>
          <legend className="sr-only">Stunden je Tag</legend>
          <div className="grid grid-cols-4 sm:grid-cols-5 gap-2">
            {workDays.map((d) => (
              <label key={d} className="text-xs text-muted">
                {WEEKDAYS_SHORT[d - 1]}
                <input id={`${id}-${d}`} className="input px-2 tabular-nums" inputMode="decimal" autoComplete="off" aria-describedby={`${id}-sum`} aria-invalid={!!value[d]?.trim() && hours[d] === undefined} value={value[d] ?? ''} onChange={(e) => onChange({ ...value, [d]: e.target.value })} />
              </label>
            ))}
          </div>
          <p id={`${id}-sum`} className={`text-xs mt-1 ${sum !== null && sum === weeklyMinutes ? 'text-muted' : 'text-amber-800'}`} aria-live="polite">
            {wrong !== null ? `Für ${WEEKDAYS_SHORT[wrong - 1]} fehlen die Stunden, z. B. 8,5 oder 8:30.` : `Zusammen ${fmtH(sum!)}${weeklyMinutes !== null && sum !== weeklyMinutes ? `, in der Woche sind es ${fmtH(weeklyMinutes)}` : ''}.`}
            {weeklyMinutes !== null && rest !== null && sum !== weeklyMinutes && (
              <button type="button" className="underline ml-1" onClick={() => onChange({ ...value, [last]: formatHoursInput(rest) })}>
                {WEEKDAYS_SHORT[last - 1]} auf {fmtH(rest)} setzen
              </button>
            )}
          </p>
          {long && <p className="text-xs text-muted mt-1">Tage bis 9 Stunden sind ohne Überstunden möglich, wenn damit das Wochenende länger wird oder der Kollektivvertrag es erlaubt, bei höchstens vier Arbeitstagen bis 10 (§ 4 AZG). Was darüber liegt, zählt als Überstunde.</p>}
        </fieldset>
      )}
    </div>
  );
}

/** Message for the field that does not fit, or null when the days make up the week. */
export function dayHoursProblem(id: string, workDays: number[], weeklyMinutes: number, value: DayTexts | null): { field: string; text: string } | null {
  if (!value || !workDays.length) return null;
  const { sum, wrong } = readDays(workDays, value);
  if (wrong !== null) return { field: `${id}-${wrong}`, text: `Bitte für ${WEEKDAYS_SHORT[wrong - 1]} die Stunden angeben, z. B. 8,5 oder 8:30.` };
  return sum === weeklyMinutes ? null : { field: `${id}-${workDays[0]}`, text: `Die Tage ergeben zusammen ${fmtH(sum!)}, in der Woche sind es ${fmtH(weeklyMinutes)}. Bitte anpassen.` };
}
