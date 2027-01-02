'use client';
import { useState } from 'react';
import clsx from 'clsx';
import { Card } from '@/components/ui';
import { useAfterTrial } from '@/components/after-trial';
import type { MonthDay } from '@/lib/month-days';
import type { PayrollQuestion } from '@/lib/payroll-questions';
import { PayrollQuestions } from '../../PayrollQuestions';

/** The month day by day, and a question about it that begins with the day. */
export function MonthView({ year, month, person, days, questions }: { year: number; month: number; person: { id: string; name: string }; days: MonthDay[]; questions: PayrollQuestion[] }) {
  const over = useAfterTrial();
  const [begin, setBegin] = useState({ text: '', n: 0 });
  return (
    <>
      <Card title="Tag für Tag" className="mt-4" padded={false}>
        <div className="overflow-x-auto p-2">
          <table className="table table-stack sm:min-w-[640px]" data-testid="month-days">
            <thead>
              <tr>
                <th scope="col">Tag</th>
                <th scope="col">Zeiten</th>
                <th scope="col" className="text-right">Pause</th>
                <th scope="col" className="text-right">Ist</th>
                <th scope="col" className="text-right">Soll</th>
                <th scope="col" className="text-right">Differenz</th>
                <th scope="col">Frei oder abwesend</th>
                {!over && (
                  <th scope="col">
                    <span className="sr-only">Rückfrage</span>
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr key={d.date} className={clsx(d.free && 'bg-paper')}>
                  <td className="font-medium whitespace-nowrap">{d.label}</td>
                  <td data-label="Zeiten" className="tabular-nums max-sm:col-span-2">{d.times.length ? d.times.map((t, i) => <span key={i} className="block whitespace-nowrap">{t}</span>) : null}</td>
                  <td data-label="Pause" className="text-right tabular-nums whitespace-nowrap">{d.breakMinutes ? `${d.breakMinutes} min` : ''}</td>
                  <td data-label="Ist" className="text-right tabular-nums whitespace-nowrap">{d.worked}</td>
                  <td data-label="Soll" className="text-right tabular-nums whitespace-nowrap">{d.target}</td>
                  <td data-label="Differenz" className={clsx('text-right tabular-nums whitespace-nowrap', d.difference && (d.minus ? 'text-red-700' : 'text-emerald-700'))}>{d.difference}</td>
                  <td data-label="Frei oder abwesend" className="max-sm:col-span-4 [overflow-wrap:anywhere]">{d.kind}</td>
                  {!over && (
                    <td className="stack-top">
                      <button className="btn-ghost btn-sm -my-2" aria-label={`Rückfrage zu ${d.label}`} onClick={() => setBegin((b) => ({ text: `${d.label}: `, n: b.n + 1 }))}>
                        Fragen
                      </button>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <PayrollQuestions year={year} month={month} questions={questions} people={[]} asks about={{ ...person, begin }} />
    </>
  );
}
