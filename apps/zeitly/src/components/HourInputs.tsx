'use client';
import clsx from 'clsx';
import { formatMinutes } from '@/domain/time';
import { parseDuration, parseHours, spellMinutes } from '@/domain/hours';

/** Hours as text ("38,5", "38:30"). The parent keeps the text and reads it with parseHours() when saving, so what is visible is what gets saved. */
export function HoursInput({ id, value, onChange, signed }: { id: string; value: string; onChange: (text: string) => void; signed?: boolean }) {
  const minutes = parseHours(value, { signed });
  const bad = value.trim() !== '' && minutes === null;
  return (
    <>
      {/* a phone keypad without a minus key would make negative balances impossible */}
      <input id={id} className={clsx('input', bad && 'border-red-500')} inputMode={signed ? 'text' : 'decimal'} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} aria-invalid={bad} aria-describedby={`${id}-read`} />
      <p id={`${id}-read`} className={clsx('text-xs mt-1', bad ? 'text-red-700' : 'text-muted')} aria-live="polite">
        {bad ? `Bitte Stunden angeben, z. B. 38,5 oder ${signed ? '-3:30' : '38:30'}` : minutes !== null && /[.,:]/.test(value) ? `= ${spellMinutes(minutes)}` : null}
      </p>
    </>
  );
}

/** Length of a working day. Shows how the text is understood and offers a choice where two readings are possible. In a grid the answer takes the full row below. */
export function DurationInput({ id, value, onChange, className, label }: { id: string; value: string; onChange: (text: string) => void; className?: string; label?: string }) {
  const d = parseDuration(value);
  return (
    <>
      <input id={id} className={clsx('input', className)} placeholder="z. B. 7:30 oder 7,5" inputMode="decimal" autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} aria-label={label} aria-describedby={`${id}-read`} />
      <div id={`${id}-read`} className="order-last col-span-full text-sm mt-1 min-h-5" data-testid="duration-hint" aria-live="polite">
        {d.kind === 'ok' && <span className="text-muted">= {spellMinutes(d.minutes)}</span>}
        {d.kind === 'ask' && (
          <span className="flex flex-wrap items-center gap-2">
            Meinst du
            {d.options.map((m) => (
              <button key={m} type="button" className="btn-secondary btn-sm" onClick={() => onChange(formatMinutes(m))}>
                {spellMinutes(m)}
              </button>
            ))}
          </span>
        )}
        {d.kind === 'bad' && value.trim().length > 1 && <span className="text-red-700">{DURATION_HELP}</span>}
      </div>
    </>
  );
}

export const DURATION_HELP = 'Bitte Dauer angeben, z. B. 7:30, 730 oder 7,5.';

/** Minutes for booking, or the message to show instead. */
export function durationToBook(text: string): { minutes: number } | { error: string } {
  const d = parseDuration(text);
  if (d.kind === 'ok') return { minutes: d.minutes };
  if (d.kind === 'ask') return { error: `Bitte auswählen, was gemeint ist: ${d.options.map(spellMinutes).join(' oder ')}.` };
  return { error: DURATION_HELP };
}
