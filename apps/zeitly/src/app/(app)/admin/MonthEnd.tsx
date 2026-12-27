import Link from 'next/link';
import { Check } from 'lucide-react';
import type { DbClient } from '@/db/client';
import { Card } from '@/components/ui';
import { monthRange, toISODate } from '@/domain/time';
import { hasRole, type Session } from '@/lib/auth';
import { listCorrections } from '@/lib/correction-store';
import { evaluateOrgMonth } from '@/lib/export/common';
import { fmtMonth } from '@/lib/format';
import { openPay } from '@/lib/open-pay';
import { missingOf, workedUnplanned, openRequests } from '@/lib/open-points';
import { monthDue, prevMonth } from '@/lib/period';
import { trialOf } from '@/lib/trial';
import { isFrozenStatus, isLockedStatus } from '@/lib/repo';

/** Closing the month that is over, step by step, until everything is approved and handed to payroll. */
export async function MonthEnd({ db, s, department }: { db: DbClient; s: Session; department?: string | null }) {
  const today = toISODate(new Date(), s.org.time_zone);
  const [year, month] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const whole = await evaluateOrgMonth(db, s, year, month);
  const due = whole.employees.filter((e) => (!department || e.user.department_id === department) && monthDue(e) && (hasRole(s.user, 'admin') || e.user.id !== s.user.id)); // somebody else approves the own month
  const payroll = hasRole(s.user, 'admin') && !department;
  const requests = await openRequests(db, s.org.id, year, month);
  const approved = due.filter((e) => isFrozenStatus(e.period?.status));
  const reported = due.filter((e) => e.period?.status === 'exported');
  if (!due.length || (approved.length === due.length && (!payroll || reported.length === due.length))) return null;
  const unapproved = due.filter((e) => !isFrozenStatus(e.period?.status));
  const corrections = await listCorrections(db, s.org.id, unapproved.map((e) => e.user.id), { ...monthRange(year, month), status: 'open' });
  // whoever has handed in a month with days without times has said why: that is looked at with the approval
  const withGaps = unapproved.filter((e) => !isLockedStatus(e.period?.status) && (missingOf(e, requests).length > 0 || workedUnplanned(e).length > 0));
  const gaps = withGaps.length > 0;
  const unclear = unapproved.filter((e) => withGaps.includes(e) || [...requests, ...corrections].some((r) => r.user_id === e.user.id)).length;
  const waiting = due.filter((e) => e.period?.status === 'submitted').length;
  const key = `${year}-${String(month).padStart(2, '0')}`;
  const left = due.length - approved.length;
  // before that the times can still change what is due
  const undecided = payroll && !left && !trialOf(s.org)?.over ? await openPay(db, s, whole) : [];
  const steps = [
    { done: !unclear, title: 'Fehlende Zeiten und Anträge klären', text: unclear ? `bei ${unclear} ${unclear === 1 ? 'Person' : 'Personen'}` : 'nichts offen', href: gaps ? `/admin?m=${key}${department ? `&abt=${department}` : ''}#klaeren` : '/admin/freigaben' },
    { done: !left, title: 'Monate freigeben', text: left ? [`${approved.length} von ${due.length} freigegeben`, waiting && `${waiting} eingereicht`].filter(Boolean).join(', ') : `alle ${due.length} freigegeben`, href: '/admin/freigaben' },
    ...(undecided.length ? [{ done: false, title: 'Zulagen und Spesen eintragen', text: undecided.map((x) => x.text).join(', '), href: `/admin/export?m=${key}#${undecided[0].at}` }] : []),
    ...(payroll ? [{ done: reported.length === due.length, title: 'An die Lohnverrechnung senden', text: reported.length ? `${reported.length} von ${due.length} gemeldet` : 'noch nicht gemeldet', href: `/admin/export?m=${key}` }] : []),
  ];
  const next = steps.findIndex((x) => !x.done);
  return (
    <Card title={`${fmtMonth(year, month)} abschließen`} className="mb-4">
      <ol className="divide-y divide-line text-sm" data-testid="month-end">
        {steps.map((x, i) => (
          <li key={x.title} className="py-2 flex items-center gap-3" data-done={x.done}>
            <span className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center font-semibold ${x.done ? 'bg-emerald-100 text-emerald-800' : 'border border-line text-muted'}`}>{x.done ? <Check className="w-4 h-4" aria-label="erledigt" /> : i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className={`font-medium ${x.done ? 'text-muted' : ''}`}>{x.title}</span> <span className="text-muted">· {x.text}</span>
            </span>
            {!x.done && (
              <Link href={x.href} className={`${i === next ? 'btn-primary' : 'btn-ghost'} btn-sm shrink-0`} aria-label={`${x.title}: ansehen`}>
                Ansehen
              </Link>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
