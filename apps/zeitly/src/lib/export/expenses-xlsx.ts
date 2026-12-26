import 'server-only';
import ExcelJS from 'exceljs';
import { EXPENSE_KINDS, totalOfExpenses, type Expense } from '@/domain/expenses';
import { fmtDate } from '../format';
import { style } from './payroll-xlsx';

export interface ExpenseLog {
  name: string;
  personnelNo: string | null;
  /** With the name of its receipt in the ZIP. */
  expenses: Array<Expense & { file: string | null }>;
}

export const expenseState = (x: Pick<Expense, 'state' | 'refused' | 'settledOn'>): string =>
  x.state === 'refused' ? `nicht übernommen: ${x.refused}` : x.state === 'settled' ? `ausbezahlt am ${fmtDate(x.settledOn!)}` : x.state === 'paid' ? 'mit dem Lohn' : 'offen';

/** The expenses as bookkeeping needs them: what for, how much, and which receipt belongs to it. */
export async function buildExpensesXlsx(people: ExpenseLog[]): Promise<Uint8Array> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Fairhours';
  const ws = wb.addWorksheet('Auslagen');
  ws.columns = [
    { header: 'Person', key: 'name' },
    { header: 'Datum', key: 'date' },
    { header: 'Art', key: 'kind' },
    { header: 'Zweck', key: 'purpose' },
    { header: 'Betrag €', key: 'amount' },
    { header: 'Beleg', key: 'file' },
    { header: 'Stand', key: 'state' },
  ];
  const sums = wb.addWorksheet('Summen');
  sums.columns = [
    { header: 'Personalnummer', key: 'pn' },
    { header: 'Person', key: 'name' },
    { header: 'Auslagen', key: 'n' },
    { header: 'Betrag €', key: 'amount' },
    { header: 'davon offen €', key: 'open' },
  ];
  for (const p of people) {
    for (const x of p.expenses) ws.addRow({ name: p.name, date: fmtDate(x.date), kind: EXPENSE_KINDS[x.kind], purpose: x.purpose, amount: x.amount, file: x.file ?? 'fehlt', state: expenseState(x) });
    // what was turned down is no expense of the company
    const counted = p.expenses.filter((x) => x.state !== 'refused');
    sums.addRow({ pn: p.personnelNo ?? '', name: p.name, n: counted.length, amount: totalOfExpenses(counted), open: totalOfExpenses(counted.filter((x) => x.state === 'open')) });
  }
  ws.getColumn('amount').numFmt = '#,##0.00';
  for (const k of ['amount', 'open']) sums.getColumn(k).numFmt = '#,##0.00';
  style(ws);
  style(sums);
  return new Uint8Array((await wb.xlsx.writeBuffer()) as ArrayBuffer);
}
