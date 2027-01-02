export interface OvertimeCost {
  minutes: number;
  /** EUR for these hours by the cost rate, without a surcharge. */
  base: number;
  /** EUR on top by the percentages. */
  surcharge: number;
  /** Minutes of people without a cost rate; they are in no amount. */
  unrated: number;
}

/** What the overtime of a month comes to, whether it is paid or kept as time. Hours that an all-in salary covers are not handed in. */
export function overtimeCost(people: Array<{ ot50: number; ot100: number; rate: number | null }>, percent: { percent50: number; percent100: number }): OvertimeCost {
  const out: OvertimeCost = { minutes: 0, base: 0, surcharge: 0, unrated: 0 };
  for (const { ot50, ot100, rate } of people) {
    out.minutes += ot50 + ot100;
    if (rate === null) out.unrated += ot50 + ot100;
    out.base += ((ot50 + ot100) / 60) * (rate ?? 0);
    out.surcharge += ((ot50 * percent.percent50 + ot100 * percent.percent100) / 6000) * (rate ?? 0);
  }
  return out;
}
