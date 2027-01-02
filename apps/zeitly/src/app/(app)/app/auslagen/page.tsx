import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { getDb } from '@/db/client';
import { expenseRules, totalOfExpenses } from '@/domain/expenses';
import { fmtAmount } from '@/domain/pay-items';
import { monthRange, toISODate } from '@/domain/time';
import { firstTripDay } from '@/domain/trips';
import { getT } from '@/i18n/server';
import { requireSession } from '@/lib/auth';
import { listExpenses, shown } from '@/lib/expenses';
import { fmtMonth } from '@/lib/format';
import { prevMonth } from '@/lib/period';
import { Card, PageHeader } from '@/components/ui';
import { Expenses } from './Expenses';

export const dynamic = 'force-dynamic';

export default async function ExpensesPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  if (s.user.role === 'payroll') redirect('/admin/export');
  const t = await getT(s.user);
  const today = toISODate(new Date(), s.org.time_zone);
  const m = /^20\d{2}-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5, 7))];
  const { from, to } = monthRange(year, month);
  const expenses = await listExpenses(await getDb(), s.org.id, from, to, [s.user.id]);
  const sum = totalOfExpenses(expenses.filter((x) => x.state !== 'refused'));
  const [py, pm] = prevMonth(year, month);
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const path = (y: number, mo: number) => `/app/auslagen?m=${y}-${String(mo).padStart(2, '0')}`;
  return (
    <div className="max-w-xl">
      <PageHeader title={t('Auslagen')} subtitle={t('Was du für die Firma bezahlt hast')} />
      <div className="flex items-center justify-between gap-3 mb-3">
        <Link href={path(py, pm)} className="btn-ghost btn-sm" aria-label={t('Voriger Monat')}>
          <ChevronLeft className="w-5 h-5" />
        </Link>
        <h2 className="font-semibold">{fmtMonth(year, month, t)}</h2>
        {to < today ? (
          <Link href={path(ny, nm)} className="btn-ghost btn-sm" aria-label={t('Nächster Monat')}>
            <ChevronRight className="w-5 h-5" />
          </Link>
        ) : (
          <span className="w-11" />
        )}
      </div>
      <Card>
        {sum > 0 && (
          <p className="text-lg font-semibold mb-3 tabular-nums" data-testid="expense-sum">
            {fmtAmount(sum, 'eur')}
          </p>
        )}
        <Expenses expenses={expenses.map(shown)} on={expenseRules(s.org.settings).on} day={today < to ? today : to} first={firstTripDay(today)} last={today} />
      </Card>
      {expenses.length > 0 && (
        <a className="btn-secondary btn-sm mt-3" href={`/api/export/expenses?year=${year}&month=${month}`}>
          <Download className="w-4 h-4" /> {t('Auslagen mit Belegen (ZIP)')}
        </a>
      )}
      <p className="text-sm text-muted mt-3">{t('Eine Auslage zählt zu dem Monat, in dem der Beleg ausgestellt ist. Heb die Belege auf, bis das Büro sagt, dass es sie nicht mehr braucht.')}</p>
    </div>
  );
}
