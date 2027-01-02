import Link from 'next/link';
import { onlyHours } from '@/domain/rules';
import { notFound, redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { payrollMonth, submittedLabel } from '@/lib/export/common';
import { fmtDateTime, fmtH, fmtMonth, PERIOD_LABELS } from '@/lib/format';
import { monthDays, monthHref } from '@/lib/month-days';
import { payrollQuestions } from '@/lib/payroll-questions';
import { settlementLines } from '@/lib/settlement-text';
import { SettlementList } from '@/components/SettlementList';
import { Badge, Card, PageHeader, Stat } from '@/components/ui';
import { MonthView } from './MonthView';

export const dynamic = 'force-dynamic';

/** What payroll may already download as a PDF, to look something up: one person's month, only to read. */
export default async function PayrollMonthPage({ params, searchParams }: { params: { id: string }; searchParams: { m?: string } }) {
  const s = await requireSession();
  const m = /^(20\d{2})-(0[1-9]|1[0-2])$/.exec(searchParams.m ?? '');
  if (!m || !/^[0-9a-f-]{36}$/i.test(params.id)) notFound();
  const [year, month] = [Number(m[1]), Number(m[2])];
  if (s.user.role !== 'payroll') redirect(monthHref(params.id, year, month, false));
  const db = await getDb();
  const e = (await payrollMonth(db, s, year, month, [params.id])).employees[0];
  if (!e) notFound();
  const tz = s.org.time_zone;
  const { summary, period } = e;
  const status = period?.status ?? 'open';
  const questions = (await payrollQuestions(db, s, year, month)).filter((q) => q.userId === e.user.id);
  const plain = onlyHours(e.employment, summary);
  return (
    <div>
      <Link className="text-sm underline" href={`/admin/export?m=${searchParams.m}#summen`}>
        Zurück zum Export
      </Link>
      <PageHeader
        title={e.user.name}
        subtitle={[fmtMonth(year, month), e.user.personnel_no && `Personalnummer ${e.user.personnel_no}`].filter(Boolean).join(', ')}
        action={
          <a className="btn-secondary btn-sm" href={`/api/export/journal?year=${year}&month=${month}&userId=${e.user.id}&inline=1`} target="_blank" rel="noreferrer">
            Nachweis als PDF
          </a>
        }
      />
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted mb-3">
        <Badge tone={status === 'approved' || status === 'exported' ? 'green' : status === 'submitted' ? 'blue' : 'gray'}>{PERIOD_LABELS[status]}</Badge>
        {period?.approved_at && (status === 'approved' || status === 'exported')
          ? [fmtDateTime(period.approved_at, tz), e.approverName].filter(Boolean).join(', ')
          : status === 'submitted'
            ? `${submittedLabel(e)}. Bis zur Freigabe können sich die Zahlen noch ändern.`
            : 'Bis zur Freigabe können sich die Zahlen noch ändern.'}
      </p>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {!plain && <Stat label="Soll" value={fmtH(summary.targetMinutes)} />}
        <Stat label="Ist" value={fmtH(summary.workedMinutes)} hint={summary.creditMinutes ? `+ ${fmtH(summary.creditMinutes)} Gutschrift` : undefined} />
        {!plain && <Stat label="Überstunden" value={fmtH(summary.overtimeMinutes)} hint={summary.mehrarbeitMinutes ? `Mehrarbeit ${fmtH(summary.mehrarbeitMinutes)}` : undefined} />}
        {!plain && <Stat label="Saldo Monatsende" value={fmtH(summary.balanceEndMinutes, true)} hint={`Start ${fmtH(summary.balanceStartMinutes, true)}`} />}
      </div>
      {settlementLines(summary).length > 0 && (
        <Card title="Zeitkonto" className="mt-4">
          <SettlementList summary={summary} />
        </Card>
      )}
      <MonthView year={year} month={month} person={{ id: e.user.id, name: e.user.name }} days={monthDays(summary, tz)} questions={questions} />
    </div>
  );
}
