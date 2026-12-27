import type { PeriodSummary } from './types';

export interface OvertimeCost {
  minutes: number;
  /** EUR for these hours by the cost rate, without a surcharge. */
  base: number;
  /** EUR on top by the percentages. */
  surcharge: number;
  /** Minutes of people without a cost rate; they are in no amount. */
  unrated: number;
}

/** What the overtime of a month comes to, whether it is paid or kept as time. An all-in salary covers its own. */
export function overtimeCost(people: Array<{ summary: Pick<PeriodSummary, 'overtime50Minutes' | 'overtime100Minutes' | 'allInOvertime'>; allIn: boolean; rate: number | null }>, percent: { percent50: number; percent100: number }): OvertimeCost {
  const out: OvertimeCost = { minutes: 0, base: 0, surcharge: 0, unrated: 0 };
  for (const p of people) {
    // the contract changed within the month: only the days outside of all-in count
    const covered = p.summary.allInOvertime;
    if (p.allIn && !covered) continue;
    const ot50 = Math.max(0, p.summary.overtime50Minutes - (covered?.ot50 ?? 0));
    const ot100 = Math.max(0, p.summary.overtime100Minutes - (covered?.ot100 ?? 0));
    out.minutes += ot50 + ot100;
    if (p.rate === null) out.unrated += ot50 + ot100;
    out.base += ((ot50 + ot100) / 60) * (p.rate ?? 0);
    out.surcharge += ((ot50 * percent.percent50 + ot100 * percent.percent100) / 6000) * (p.rate ?? 0);
  }
  return out;
}
