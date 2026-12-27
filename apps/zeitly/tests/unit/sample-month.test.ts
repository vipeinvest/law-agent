import ExcelJS from 'exceljs';
import { expect, it } from 'vitest';
import { buildPayrollXlsx } from '@/lib/export/payroll-xlsx';
import { wageRows } from '@/lib/export/wages';
import { sampleMonth } from '@/lib/sample-month';

const MONTHS = [2026, 2027, 2028, 2029].flatMap((y) => Array.from({ length: 12 }, (_, i) => [y, i + 1] as const));

it('every month has the same wage types and nothing the law forbids', () => {
  const kinds = MONTHS.map(([y, m]) => {
    const { org, data, absences } = sampleMonth(y, m);
    expect(data.employees.flatMap((e) => e.summary.violations.filter((v) => v.severity !== 'info')), `${y}-${m}`).toEqual([]);
    expect(absences.map((a) => a.type), `${y}-${m}`).toEqual(['vacation', 'sick']);
    // always the hours of the contract; before Christmas and New Year half a day
    expect(data.employees.find((e) => e.user.personnel_no === '012')!.summary.balanceEndMinutes, `${y}-${m}`).toBe(420);
    return [...new Set(wageRows(org, data).map((r) => r.key ?? r.label))].filter((k) => k !== 'holiday').sort().join(' ');
  });
  expect([...new Set(kinds)]).toEqual(['Kilometergeld Prämie balanceEnd mehrarbeit normal ot50 remoteDays sick vacation']);
});

it('the workbook opens and names the people', async () => {
  const { org, data, absences } = sampleMonth(2026, 11);
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load((await buildPayrollXlsx(org, data, { absences })) as unknown as ArrayBuffer);
  expect(wb.worksheets.map((w) => w.name)).toEqual(['Lohnverrechnung', 'Lohnarten-Import', 'Zulagen und Prämien', 'Abwesenheiten', 'Tage', 'Buchungen', 'Hinweise']);
  // 21 days from Monday to Friday, two of them vacation, and two evenings with two hours more
  expect(wageRows(org, data).filter((r) => r.pn === '004').map((r) => [r.label, r.qty])).toEqual([['Normalstunden', 152], ['Überstunden 50 %', 4], ['Urlaub', 2], ['Zeitkonto Saldo Monatsende', 6.5], ['Prämie', 150]]);
});
