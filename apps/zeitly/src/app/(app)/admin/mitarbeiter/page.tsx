import Link from 'next/link';
import { agreedOn } from '@/domain/contract';
import { isYouth } from '@/domain/youth';
import { toISODate } from '@/domain/time';
import { getDb } from '@/db/client';
import { requireSession, sessionContext } from '@/lib/auth';
import { listUsers } from '@/lib/repo';
import { missingDetails } from '@/lib/staff-details';
import { onboardingOverview } from '@/lib/repo-v2';
import { ONBOARDING_LABELS, onboardingState } from '@/domain/onboarding-state';
import { departmentsOf, listDepartments } from '@/lib/departments';
import { DepartmentTabs } from '@/components/DepartmentTabs';
import { userEmployment } from '@/lib/org';
import { fmtDateTime, fmtH, ROLE_LABELS } from '@/lib/format';
import { youthRegister } from '@/lib/youth-register';
import { InviteButton } from './InviteButton';
import { JoinLink } from './JoinLink';
import { Badge, Card, PageHeader } from '@/components/ui';
import { EnterLink } from '@/components/after-trial';
import { hasNightWork } from '@/lib/night-work';
import { trialOf } from '@/lib/trial';

export const dynamic = 'force-dynamic';

export default async function EmployeesPage({ searchParams }: { searchParams: { q?: string; abt?: string; links?: string } }) {
  const s = await requireSession('admin');
  const { rules } = sessionContext(s);
  const today = toISODate(new Date(), s.org.time_zone);
  const db = await getDb();
  const users = await listUsers(db, s.org.id, { includeInactive: true });
  const all = await listDepartments(db, s.org.id);
  const { departments, department } = departmentsOf(all, users, searchParams.abt);
  const q = (searchParams.q ?? '').trim().slice(0, 100);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const found = users.filter((u) => (!department || u.department_id === department) && words.every((w) => `${u.name} ${u.email ?? ''} ${u.personnel_no ?? ''}`.toLowerCase().includes(w)));
  const ob = await onboardingOverview(db, s.org.id);
  const questionnaires = ob.some((o) => o.status || o.submitted_at); // a column only where the company uses them
  const register = await youthRegister(db, s.org);
  const young = register.filter((e) => !e.former);
  const incomplete = young.filter((e) => e.missing.length).length;
  const nightWorkers = await hasNightWork(db, s.org, today);
  const over = !!trialOf(s.org)?.over; // only to be read
  const untold = users.filter((u) => u.active && u.email && !u.invited_at && !u.last_login_at).length;
  const { rows: links } = await db.query<{ user_id: string; created_at: string }>(`select user_id, created_at from zt_join_links where org_id = $1 and expires_at > now()`, [s.org.id]);
  const linkOf = (id: string) => links.find((l) => l.user_id === id)?.created_at;
  const without = users.filter((u) => u.active && !u.email && u.role === 'employee');
  const noVacation = (await missingDetails(db, s)).filter((p) => p.vacation).length;
  // their target time comes from the roster, and without any roster every hour looks like overtime
  const byRoster = users.filter((u) => u.active && userEmployment(u).targetMode === 'plan' && !userEmployment(u).casual).length;
  const noRoster = byRoster > 0 && !(await db.query(`select 1 from zt_shifts where org_id = $1 and status = 'published' limit 1`, [s.org.id])).rows.length;
  return (
    <div>
      <PageHeader title="Mitarbeiter:innen" subtitle={`${users.filter((u) => u.active).length} aktiv`} action={
        <div className="flex flex-wrap gap-2">
          <Link href="/admin/stempeluhr" className="btn-secondary btn-sm">Stempeluhr</Link>
          <Link href="/admin/qualifikationen" className="btn-secondary btn-sm">Qualifikationen</Link>
          <EnterLink href="/admin/mitarbeiter/arbeitszeit" className="btn-secondary btn-sm">Arbeitszeit ändern</EnterLink>
          <EnterLink href="/admin/mitarbeiter/import" className="btn-secondary btn-sm">Liste einfügen</EnterLink>
          <EnterLink href="/admin/mitarbeiter/neu" className="btn-primary btn-sm">+ Person anlegen</EnterLink>
        </div>
      } />
      {!over && untold > 0 && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span>{untold === 1 ? '1 Person hat' : `${untold} Personen haben`} noch keine Einladung bekommen.</span>
            <InviteButton waiting={untold} label="Alle einladen" className="btn-primary btn-sm" />
          </div>
        </Card>
      )}
      {!over && without.length > 0 && (
        <Card className="mb-4">
          <details data-testid="join-links" className="text-sm" open={searchParams.links === '1'}>
            <summary className="cursor-pointer">
              {without.length === 1 ? '1 Person hat' : `${without.length} Personen haben`} keine E-Mail-Adresse. <span className="underline">Zugang per WhatsApp schicken</span>
            </summary>
            <p className="text-muted my-3">Jede Person bekommt einen eigenen Link und trägt dort selbst ihre E-Mail-Adresse ein. Danach stempelt sie am Handy. Wer nur am gemeinsamen Tablet stempelt, braucht das nicht.</p>
            <ul className="divide-y divide-line">
              {without.map((u) => (
                <li key={u.id} className="py-3 grid gap-2 sm:grid-cols-[12rem_1fr]">
                  <span className="font-medium [overflow-wrap:anywhere]">{u.name}</span>
                  <JoinLink userId={u.id} name={u.name} phone={u.phone ?? null} sent={linkOf(u.id) ? fmtDateTime(linkOf(u.id)!, s.org.time_zone) : null} />
                </li>
              ))}
            </ul>
          </details>
        </Card>
      )}
      {!over && noVacation > 0 && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm" data-testid="vacation-hint">
            <span>Bei {noVacation === 1 ? '1 Person' : `${noVacation} Personen`} ist der Resturlaub noch nicht eingetragen.</span>
            <Link href="/admin/mitarbeiter/angaben" className="btn-secondary btn-sm">
              Eintragen
            </Link>
          </div>
        </Card>
      )}
      {!over && noRoster && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm" data-testid="roster-hint">
            <span>
              Bei {byRoster === 1 ? '1 Person' : `${byRoster} Personen`} kommt die Soll-Zeit aus dem Dienstplan, aber es ist noch keiner veröffentlicht. Bis dahin zählt jede Stunde als Plus.
            </span>
            <Link href="/admin/dienstplan" className="btn-secondary btn-sm">
              Zum Dienstplan
            </Link>
          </div>
        </Card>
      )}
      {register.length > 0 && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm" data-testid="youth-hint">
            <span>
              {young.length === 1 ? '1 Person ist' : `${young.length || 'Keine'} Personen sind`} unter 18.{' '}
              {!young.length ? 'Im Verzeichnis der Jugendlichen stehen noch frühere Eintragungen.' : incomplete > 0 ? `Im Verzeichnis der Jugendlichen fehlen Angaben bei ${incomplete === 1 ? '1 Person' : `${incomplete} Personen`}.` : 'Das Verzeichnis der Jugendlichen ist vollständig.'}
            </span>
            <Link href="/admin/jugendliche" className="btn-secondary btn-sm">
              {incomplete > 0 && !over ? 'Ergänzen' : 'Ansehen'}
            </Link>
          </div>
        </Card>
      )}
      {nightWorkers && (
        <Card className="mb-4">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm" data-testid="night-hint">
            <span>Bei euch wird nachts gearbeitet. Ab 48 Nächten im Jahr gibt es Anspruch auf eine kostenlose Gesundheitsuntersuchung.</span>
            <Link href="/admin/nachtarbeit" className="btn-secondary btn-sm">
              Ansehen
            </Link>
          </div>
        </Card>
      )}
      {(users.length > 10 || q) && (
        <form className="flex gap-2 mb-3" role="search">
          {department && <input type="hidden" name="abt" value={department} />}
          <input name="q" type="search" className="input" placeholder="Name, E-Mail oder Personalnummer" aria-label="Person suchen" defaultValue={q} />
          <button className="btn-secondary">Suchen</button>
        </form>
      )}
      <DepartmentTabs className="mb-3" departments={departments} current={department} href={(id) => `/admin/mitarbeiter?${new URLSearchParams({ ...(q && { q }), ...(id && { abt: id }) })}`} />
      {found.length === 0 && (
        <p className="text-sm text-muted mb-3" role="status">
          Niemand gefunden. <Link href="/admin/mitarbeiter" className="underline">Alle anzeigen</Link>
        </p>
      )}
      <Card padded={false}>
        <div className="overflow-x-auto p-2">
          <table className="table table-stack stack-3 sm:min-w-[640px]">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Rolle</th>
                <th scope="col">Modell</th>
                <th scope="col" className="text-right">Wo-Std</th>
                {questionnaires && <th scope="col">Fragebogen</th>}
                <th scope="col">Letzte Anmeldung</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {found.map((u) => {
                const e = agreedOn(userEmployment(u, rules), today);
                return (
                  <tr key={u.id} className={u.active ? '' : 'opacity-60'}>
                    <td>
                      <Link href={`/admin/mitarbeiter/${u.id}`} className="font-medium hover:underline">
                        {u.name}
                      </Link>
                      <div className="text-xs text-muted">
                        {u.email ?? 'ohne E-Mail'}
                        {u.personnel_no && <> · <span className="whitespace-nowrap">{u.personnel_no}</span></>}
                        {u.department_id ? ` · ${all.find((d) => d.id === u.department_id)?.name}` : ''}
                      </div>
                    </td>
                    <td data-label="Rolle">{ROLE_LABELS[u.role]}</td>
                    <td data-label="Modell" className="text-xs">
                      {e.recordsTime === false ? 'Keine Zeiterfassung' : e.recordMode === 'full' ? 'Beginn/Ende' : 'Nur Dauer'}
                      {e.gleitzeit ? ' · Gleitzeit' : ''}
                      {e.allIn ? ' · All-in' : ''}
                      {e.azgExempt ? ' · AZG-ausgenommen' : ''}
                      {e.casual ? ' · fallweise' : ''}
                      {e.freelance ? ' · freier Vertrag' : ''}
                      {isYouth(u.employment ?? {}, today) ? ' · unter 18' : ''}
                    </td>
                    <td data-label="Wochenstunden" className="text-right tabular-nums">{u.role === 'payroll' || e.recordsTime === false ? '–' : e.casual || (!e.weeklyMinutes && (e.freelance || e.targetMode === 'plan')) ? 'nach Bedarf' : fmtH(e.weeklyMinutes)}</td>
                    {questionnaires && <td data-label="Fragebogen" className="text-xs">{(() => {
                      const o = ob.find((x) => x.user_id === u.id);
                      if (u.role === 'payroll') return <span className="text-muted">–</span>;
                      const href = `/admin/mitarbeiter/${u.id}?tab=onboarding`;
                      const { kind } = onboardingState({ link: o?.status && o.expires_at ? { status: o.status, expiresAt: o.expires_at } : null, submittedAt: o?.submitted_at ?? null, reviewedAt: o?.reviewed_at ?? null, sentToPayrollAt: o?.sent_to_payroll_at ?? null, submittedBefore: !!o?.submitted_before });
                      const { text, tone } = ONBOARDING_LABELS[kind];
                      if (kind === 'none') return <Link href={href} className="underline text-muted">{text}</Link>;
                      if (kind === 'submitted' || kind === 'changed') return <Link href={href}><Badge tone={tone}>{text} – prüfen</Badge></Link>;
                      return <Badge tone={tone}>{kind === 'opened' ? `offen (${o?.completeness ?? 0} %)` : text}</Badge>;
                    })()}</td>}
                    <td data-label="Letzte Anmeldung" className={`text-xs text-muted${u.last_login_at ? ' max-sm:!hidden' : ''}`}>{u.last_login_at ? fmtDateTime(u.last_login_at, s.org.time_zone) : u.invited_at ? <>eingeladen{u.active && u.email && <InviteButton userId={u.id} label="nochmals senden" className="block underline" />}</> : '–'}</td>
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
