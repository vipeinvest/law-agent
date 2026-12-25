import type { PeriodSummary } from '@/domain/types';
import { de, type Translate } from '@/i18n/core';
import { settlementLines } from '@/lib/settlement-text';

/** What becomes of the overtime of a month, for the person and for whoever decides. */
export function SettlementList({ summary, t = de }: { summary: PeriodSummary; t?: Translate }) {
  const lines = settlementLines(summary, t);
  if (!lines.length) return null;
  return (
    <dl className="text-sm space-y-1" data-testid="settlement">
      {lines.map(([label, value], i) => (
        <div key={i} className="flex justify-between gap-4">
          <dt className="text-muted min-w-0 [overflow-wrap:anywhere]">{label}</dt>
          <dd className="font-medium tabular-nums whitespace-nowrap">{value}</dd>
        </div>
      ))}
    </dl>
  );
}
