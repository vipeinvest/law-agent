import Link from 'next/link';
import { contractOn } from '@/domain/contract';
import { toISODate } from '@/domain/time';
import { getDb } from '@/db/client';
import { requireSession, sessionContext } from '@/lib/auth';
import { listUsers } from '@/lib/repo';
import { onboardingOverview } from '@/lib/repo-v2';
import { ONBOARDING_LABELS, onboardingState } from '@/domain/onboarding-state';
import { listDepartments } from '@/lib/departments';
import { userEmployment } from '@/lib/org';
import { fmtDateTime, fmtH, ROLE_LABELS } from '@/lib/format';
import { InviteButton } from './InviteButton';
import { Badge, Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function EmployeesPage() {
  const s = await requireSession('admin');
  const { rules } = sessionContext(s);
  const db = await getDb();
  const users = await listUsers(db, s.org.id, { includeInactive: true });
  const departments = await listDepartments(db, s.org.id);
  const ob = await onboardingOverview(db, s.org.id);
  const untold = users.filter((u) => u.active && u.email && !u.invited_at && !u.last_login_at).length;
  return (
    <div>
      <PageHeader title="Mitarbeiter:innen" subtitle={`${users.filter((u) => u.active).length} aktiv`} action={
        <div className="flex gap-2">
          <Link href="/admin/stempeluhr" className="btn-secondary btn-sm">Stempeluhr</Link>
          <Link href="/admin/mitarbeiter/import" className="btn-secondary btn-sm">Liste einfügen</Link>
          <Link href="/admin/mitarbeiter/neu" className="btn-primary btn-sm">+ Einladen</Link>
        </div>
      } />
      {untold > 0 && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>{untold === 1 ? '1 Person hat' : `${untold} Personen haben`} noch keine Einladung bekommen.</span>
            <InviteButton waiting={untold} label="Alle einladen" className="btn-primary btn-sm" />
          </div>
        </Card>
      )}
      <Card padded={false}>
        <div className="overflow-x-auto p-2">
          <table className="table table-stack stack-3 sm:min-w-[640px]">
            <thead>
              <tr>
                <th>Name</th>
                <th>Rolle</th>
                <th>Modell</th>
                <th className="text-right">Wo-Std</th>
                <th>Onboarding</th>
                <th>Letzte Anmeldung</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {users.map((u) => {
                const e = contractOn(userEmployment(u, rules), toISODate(new Date(), s.org.time_zone));
                return (
                  <tr key={u.id} className={u.active ? '' : 'opacity-60'}>
                    <td>
                      <Link href={`/admin/mitarbeiter/${u.id}`} className="font-medium hover:underline">
                        {u.name}
                      </Link>
                      <div className="text-xs text-muted">
                        {u.email ?? 'ohne E-Mail'}
                        {u.personnel_no ? ` · ${u.personnel_no}` : ''}
                        {u.department_id ? ` · ${departments.find((d) => d.id === u.department_id)?.name}` : ''}
                      </div>
                    </td>
                    <td data-label="Rolle">{ROLE_LABELS[u.role]}</td>
                    <td data-label="Modell" className="text-xs">
                      {e.recordsTime === false ? 'Keine Zeiterfassung' : e.recordMode === 'full' ? 'Beginn/Ende' : 'Nur Dauer'}
                      {e.gleitzeit ? ' · Gleitzeit' : ''}
                      {e.allIn ? ' · All-in' : ''}
                      {e.azgExempt ? ' · AZG-ausgenommen' : ''}
                    </td>
                    <td data-label="Wochenstunden" className="text-right tabular-nums">{u.role === 'payroll' || e.recordsTime === false ? '–' : fmtH(e.weeklyMinutes)}</td>
                    <td data-label="Onboarding" className="text-xs">{(() => {
                      const o = ob.find((x) => x.user_id === u.id);
                      if (u.role === 'payroll') return <span className="text-muted">–</span>;
                      const href = `/admin/mitarbeiter/${u.id}?tab=onboarding`;
                      const { kind } = onboardingState({ link: o?.status && o.expires_at ? { status: o.status, expiresAt: o.expires_at } : null, submittedAt: o?.submitted_at ?? null, reviewedAt: o?.reviewed_at ?? null, sentToPayrollAt: o?.sent_to_payroll_at ?? null, submittedBefore: !!o?.submitted_before });
                      const { text, tone } = ONBOARDING_LABELS[kind];
                      if (kind === 'none') return <Link href={href} className="underline text-muted">{text}</Link>;
                      if (kind === 'submitted' || kind === 'changed') return <Link href={href}><Badge tone={tone}>{text} – prüfen</Badge></Link>;
                      return <Badge tone={tone}>{kind === 'opened' ? `offen (${o?.completeness ?? 0} %)` : text}</Badge>;
                    })()}</td>
                    <td data-label="Letzte Anmeldung" className="text-xs text-muted">{u.last_login_at ? fmtDateTime(u.last_login_at, s.org.time_zone) : u.invited_at ? <>eingeladen{u.active && u.email && <InviteButton userId={u.id} label="nochmals senden" className="block underline" />}</> : '–'}</td>
                    <td className="stack-top">{u.active ? <Badge tone="green">aktiv</Badge> : <Badge tone="gray">deaktiviert</Badge>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
