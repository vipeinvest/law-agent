import { getDb } from '@/db/client';
import { toISODate } from '@/domain/time';
import { hasRole, requireSession } from '@/lib/auth';
import { listDepartments } from '@/lib/departments';
import { fmtDate, fmtDateTime } from '@/lib/format';
import { noticePeople, sentNotices } from '@/lib/notices';
import { visibleUsers } from '@/lib/repo';
import { NoticeText } from '@/components/Notices';
import { Badge, Card, PageHeader } from '@/components/ui';
import { StandsIn } from '../StandsIn';
import { WithdrawButton, WriteNotice } from './WriteNotice';

export const dynamic = 'force-dynamic';

export default async function SentNoticesPage() {
  const s = await requireSession('manager');
  const db = await getDb();
  const tz = s.org.time_zone;
  const admin = hasRole(s.user, 'admin');
  const [notices, people, departments] = [await sentNotices(db, s), await noticePeople(db, s), await listDepartments(db, s.org.id)];
  const groups = departments.map((d) => ({ id: d.id, name: d.name, count: people.filter((p) => p.department_id === d.id).length })).filter((d) => d.count);
  return (
    <div className="space-y-4">
      <PageHeader title="Mitteilungen" subtitle={admin ? 'Allen, einer Abteilung oder einzelnen Personen schreiben und sehen, wer es gelesen hat' : 'Deinem Team schreiben und sehen, wer es gelesen hat'} action={people.length > 0 && <WriteNotice payroll={admin && (await visibleUsers(db, s.user)).some((u) => u.role === 'payroll')} everybody={admin ? 'Alle' : 'Mein Team'} people={people.map((p) => ({ id: p.id, name: p.name }))} departments={groups} today={toISODate(new Date(), tz)} />} />
      <StandsIn s={s} />
      {!notices.length && (
        <Card>
          <p className="text-sm text-muted max-w-prose">{people.length ? 'Noch keine Mitteilung gesendet. Sie erscheint bei den Empfänger:innen auf der Startseite und am gemeinsamen Tablet, bis sie auf „Gelesen“ tippen.' : 'Du hast noch kein Team, dem du schreiben kannst.'}</p>
        </Card>
      )}
      {notices.map((n) => (
        <Card key={n.id}>
          <article data-testid="sent-notice" className="text-sm space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-semibold text-base [overflow-wrap:anywhere]">{n.title}</h2>
                <p className="text-muted [overflow-wrap:anywhere]">
                  An: {n.audience}. {n.from && `${n.from}, `}
                  {fmtDateTime(n.createdAt, tz)}
                  {n.showUntil && `, sichtbar bis ${fmtDate(n.showUntil)}`}
                </p>
              </div>
              {n.over ? <Badge tone="gray">beendet</Badge> : <WithdrawButton id={n.id} title={n.title} />}
            </div>
            <NoticeText body={n.body} />
            <details>
              <summary className="cursor-pointer font-medium">
                {n.read.length} von {n.read.length + n.open.length + n.unreachable.length} gelesen
              </summary>
              <div className="mt-2 space-y-2 [overflow-wrap:anywhere]">
                {n.open.length > 0 && (
                  <p>
                    <span className="text-muted">Noch nicht gelesen: </span>
                    {n.open.join(', ')}
                  </p>
                )}
                {n.read.length > 0 && (
                  <ul>
                    {n.read.map((r, i) => (
                      <li key={i} className="flex justify-between gap-3 max-w-md">
                        <span className="min-w-0">{r.name}</span>
                        <span className="text-muted tabular-nums shrink-0">{fmtDateTime(r.at, tz)}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </details>
            {n.unreachable.length > 0 && !n.over && <p className="text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 [overflow-wrap:anywhere]">Sehen die Mitteilung weder in der App noch am Tablet, bitte persönlich informieren: {n.unreachable.join(', ')}</p>}
            {n.mailFailed.length > 0 && <p className="text-muted [overflow-wrap:anywhere]">{n.mailLimit ? 'Wegen des Tageslimits der Testphase nicht alle E-Mails gesendet. ' : ''}Keine E-Mail ging an: {n.mailFailed.join(', ')}</p>}
          </article>
        </Card>
      ))}
    </div>
  );
}
