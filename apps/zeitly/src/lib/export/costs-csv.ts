import type { CostFigures, CostReport } from '@/domain/costs';
import { csvRows } from './csv';

const euro = (n: number) => n.toFixed(2).replace('.', ',');
const hours = (min: number) => (min / 60).toFixed(2).replace('.', ',');

/** One line per person; the budget stands in the line of the department. */
export function buildCostsCsv(r: CostReport): string {
  const figures = (f: CostFigures, rated = true) => [f.plan, f.planned, f.actual, f.forecast].flatMap((x) => [hours(x.minutes), rated ? euro(x.cost) : '']);
  const lines = r.rows.flatMap((row) => {
    const name = row.department?.name ?? 'Ohne Abteilung';
    const cc = row.department?.costCenter ?? '';
    return [...row.people.map((p) => [name, cc, p.name, ...figures(p, p.rated), '', p.rated ? euro(p.forecast.surcharge) : '']), [name, cc, 'Summe', ...figures(row), row.budget ? euro(row.budget) : '', euro(row.forecast.surcharge)]];
  });
  return csvRows(['Abteilung', 'Kostenstelle', 'Person', 'Plan Std', 'Plan EUR', 'Plan bis gestern Std', 'Plan bis gestern EUR', 'Ist bis gestern Std', 'Ist bis gestern EUR', 'Voraussichtlich Std', 'Voraussichtlich EUR', 'Budget EUR', 'Voraussichtlich davon Zuschläge EUR'], [...lines, ['Gesamt', '', '', ...figures(r.total), r.total.budget ? euro(r.total.budget) : '', euro(r.total.forecast.surcharge)]]);
}
