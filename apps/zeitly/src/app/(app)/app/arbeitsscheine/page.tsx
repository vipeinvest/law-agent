import { redirect } from 'next/navigation';
import { FileText } from 'lucide-react';
import { getDb } from '@/db/client';
import { addDays, formatMinutes, toISODate } from '@/domain/time';
import { SLIP_DAYS, totalOf } from '@/domain/work-slip';
import { getT } from '@/i18n/server';
import { requireSession } from '@/lib/auth';
import { fmtDate } from '@/lib/format';
import { isForgotten } from '@/lib/open-points';
import { getTimer, listProjects } from '@/lib/repo';
import { timerState } from '@/lib/timer';
import { isTravel } from '@/domain/types';
import { bookedJobs, listSlips, workSlips } from '@/lib/work-slips';
import { Badge, Card, PageHeader } from '@/components/ui';
import { SlipsWaiting } from '@/components/SlipsWaiting';
import { NewSlip } from './NewSlip';

export const dynamic = 'force-dynamic';

export default async function SlipsPage() {
  const s = await requireSession();
  if (s.user.role === 'payroll') redirect('/admin/export');
  const t = await getT(s.user);
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const on = workSlips(s.org);
  const slips = await listSlips(db, s.org.id, { userId: s.user.id, from: addDays(today, -90) }, 100);
  const jobs = on ? await bookedJobs(db, s.org, s.user, addDays(today, -SLIP_DAYS), today) : [];
  const timer = on ? await getTimer(db, s.user.id) : null;
  const running = timer?.project_id && timer.type !== 'oncall' && !isForgotten(timer) ? timer : null;
  if (running) {
    // the customer signs while the clock still runs
    const minutes = timerState(running).elapsedMinutes;
    let job = jobs.find((j) => j.date === today && j.projectId === running.project_id);
    if (!job) jobs.unshift((job = { date: today, projectId: running.project_id!, work: 0, travel: 0, done: running.note ?? '', written: slips.some((x) => x.date === today && x.projectId === running.project_id) }));
    job[isTravel(running.type) ? 'travel' : 'work'] += minutes;
  }
  return (
    <div className="max-w-xl space-y-4">
      <PageHeader title={t('Arbeitsscheine')} subtitle={t('Der Kunde unterschreibt gleich am Handy')} />
      <SlipsWaiting userId={s.user.id} />
      {on && <NewSlip userId={s.user.id} asked={today} timeZone={s.org.time_zone} jobs={jobs} first={running?.project_id ?? null} projects={(await listProjects(db, s.org.id)).map((p) => ({ id: p.id, code: p.code, name: p.name, billable: p.billable, customer: p.customer }))} />}
      <Card>
        {slips.length ? (
          <ul className="divide-y divide-line text-sm" data-testid="slips">
            {slips.map((x) => (
              <li key={x.id} className="py-2.5 flex items-start justify-between gap-3">
                <div className="min-w-0 [overflow-wrap:anywhere]">
                  <div className="font-medium">{x.customer ?? x.project}</div>
                  <div className="text-muted tabular-nums">{[`Nr. ${x.no}`, fmtDate(x.date, { weekday: true, year: false }, t), x.lines.length > 0 && `${formatMinutes(totalOf(x.lines))} h`].filter(Boolean).join(', ')}</div>
                  {!x.signedAt && <Badge tone="amber">{t('ohne Unterschrift')}</Badge>}
                </div>
                <a className="btn-ghost btn-sm shrink-0" href={`/api/slips/${x.id}`} target="_blank" rel="noreferrer" aria-label={t('Arbeitsschein Nr. {n} ansehen', { n: x.no })}>
                  <FileText className="w-4 h-4" /> PDF
                </a>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">{on ? t('Hier stehen deine Arbeitsscheine der letzten drei Monate.') : t('Arbeitsscheine werden in deinem Betrieb hier nicht geschrieben.')}</p>
        )}
      </Card>
    </div>
  );
}
