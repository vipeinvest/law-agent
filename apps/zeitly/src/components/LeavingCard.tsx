import { fmtDate, fmtDays, fmtH, fmtNumber } from '@/lib/format';
import { leavingNotes, type Leaving } from '@/lib/leaving';

/** Open vacation and time account of somebody who leaves, with the sum behind it. */
export function LeavingFigures({ l }: { l: Leaving }) {
  const v = l.vacation;
  const year = l.endDate.slice(0, 4);
  const lines: Array<[string, number]> = [
    ...(v.start ? [[`Stand ${fmtDate(v.start.date)}`, v.start.days] as [string, number]] : [...(v.carryOver ? [[`Rest aus ${Number(year) - 1}`, v.carryOver] as [string, number]] : []), [`Anspruch ${year}`, v.entitlement] as [string, number]]),
    ...(v.after ? [['Anteil nach dem Austritt', -v.after] as [string, number]] : []),
    ...(v.corrections ? [['Korrekturen', v.corrections] as [string, number]] : []),
    ...(v.used ? [['Genommen oder genehmigt', -v.used] as [string, number]] : []),
  ];
  const notes = leavingNotes(l);
  return (
    <div className="grid sm:grid-cols-2 gap-x-8 gap-y-4 text-sm" data-testid="leaving">
      <div>
        <div className="flex justify-between gap-3 text-base font-semibold">
          <span>Offener Urlaub</span>
          <span className="tabular-nums">{l.unknown ? 'nicht bekannt' : fmtDays(v.days)}</span>
        </div>
        <dl className="mt-1 text-muted">
          {lines.map(([label, days]) => (
            <div key={label} className="flex justify-between gap-3">
              <dt>{label}</dt>
              <dd className="tabular-nums">
                {days < 0 ? '− ' : ''}
                {fmtNumber(Math.abs(days))}
              </dd>
            </div>
          ))}
        </dl>
      </div>
      {l.recordsTime && (
        <div>
          <div className="flex justify-between gap-3 text-base font-semibold">
            <span>Zeitkonto</span>
            <span className="tabular-nums">{l.balanceMinutes === null ? 'offen' : fmtH(l.balanceMinutes, true)}</span>
          </div>
          {l.balanceMinutes === null && <p className="mt-1 text-muted">Steht nach dem letzten Arbeitstag fest.</p>}
        </div>
      )}
      {notes.length > 0 && (
        <ul className="sm:col-span-2 space-y-1 list-disc pl-5 text-muted">
          {notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
