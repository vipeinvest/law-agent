import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { getDb } from '@/db/client';
import { expenseRules } from '@/domain/expenses';
import { journeyRules, totalOf, worthOf } from '@/domain/journeys';
import { fmtAmount } from '@/domain/pay-items';
import { monthRange, toISODate } from '@/domain/time';
import { firstTripDay } from '@/domain/trips';
import { getT } from '@/i18n/server';
import { requireSession } from '@/lib/auth';
import { fmtMonth } from '@/lib/format';
import { listJourneys } from '@/lib/journeys';
import { prevMonth } from '@/lib/period';
import { Card, PageHeader } from '@/components/ui';
import { Journeys } from './Journeys';

export const dynamic = 'force-dynamic';

export default async function JourneysPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  if (s.user.role === 'payroll') redirect('/admin/export');
  const t = await getT(s.user);
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const m = /^20\d{2}-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5, 7))];
  const { from, to } = monthRange(year, month);
  const rules = journeyRules(s.org.settings);
  const journeys = await listJourneys(await getDb(), s.org.id, from, to, [s.user.id]);
  const sum = journeys.filter((j) => !j.refused).reduce((n, j) => n + totalOf(worthOf(j, rules, tz)) * 100, 0) / 100;
  const [py, pm] = prevMonth(year, month);
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const path = (y: number, mo: number) => `/app/dienstreisen?m=${y}-${String(mo).padStart(2, '0')}`;
  return (
    <div className="max-w-xl">
      <PageHeader title={t('Dienstreisen')} subtitle={t('Taggeld und Nächtigungsgeld')} />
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
          <p className="text-lg font-semibold mb-3 tabular-nums" data-testid="journey-sum">
            {fmtAmount(sum, 'eur')}
          </p>
        )}
        <Journeys journeys={journeys.map(({ userId: _, ...x }) => x)} rules={rules} tz={tz} day={today < to ? today : to} first={firstTripDay(today)} last={today} />
      </Card>
      {journeys.length > 0 && (
        <a className="btn-secondary btn-sm mt-3" href={`/api/export/journeys?year=${year}&month=${month}`}>
          <Download className="w-4 h-4" /> {t('Dienstreisen')} (Excel)
        </a>
      )}
      <p className="text-sm text-muted mt-3">{t('Eine Dienstreise zählt zu dem Monat, in dem sie endet. Arbeitszeit und Fahrten mit dem eigenen Fahrzeug trägst du extra ein.')} {expenseRules(s.org.settings).on ? t('Rechnungen für Hotel oder Bahn trägst du unter „Auslagen“ ein.') : t('Rechnungen für Hotel oder Bahn gibst du wie bisher im Büro ab.')}</p>
    </div>
  );
}
