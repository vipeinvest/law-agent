import Link from 'next/link';
import { Check } from 'lucide-react';
import type { DbClient } from '@/db/client';
import { Card } from '@/components/ui';
import { orgRules, type OrgRow } from '@/lib/org';
import { trialOf } from '@/lib/trial';
import { HideSteps } from './HideSteps';

/** First steps of a company that registered itself. What is done comes from the data, nobody ticks anything. */
export async function StartSteps({ db, org }: { db: DbClient; org: OrgRow }) {
  if (org.plan !== 'trial' || trialOf(org)?.over || org.settings.startHidden) return null;
  const { rows } = await db.query<{ people: boolean; reachable: boolean; invited: boolean; pinless: boolean; planned: boolean; booked: boolean }>(
    `select exists (select 1 from zt_users where org_id = $1 and deleted_at is null and role not in ('owner','payroll')) as people,
            exists (select 1 from zt_users where org_id = $1 and deleted_at is null and role not in ('owner','payroll') and email is not null) as reachable,
            exists (select 1 from zt_users where org_id = $1 and deleted_at is null and role not in ('owner','payroll') and coalesce(invited_at, last_login_at) is not null) as invited,
            exists (select 1 from zt_users u where org_id = $1 and deleted_at is null and active and email is null and not exists (select 1 from zt_pins p where p.user_id = u.id)) as pinless,
            exists (select 1 from zt_shifts where org_id = $1 and status = 'published') as planned,
            exists (select 1 from zt_time_entries where org_id = $1 and deleted_at is null) or exists (select 1 from zt_timers where org_id = $1) as booked`,
    [org.id],
  );
  const { people, reachable, invited, pinless, planned, booked } = rows[0];
  const tablet = { done: people && !pinless, title: 'PINs fürs Tablet vergeben', text: 'Wer keine E-Mail-Adresse hat, stempelt an einem gemeinsamen Tablet.', href: '/admin/stempeluhr' };
  const steps = [
    { done: !!org.legal_name && !!org.address, title: 'Firmendaten ergänzen', text: 'Name und Adresse stehen auf den Arbeitszeitnachweisen.', href: '/admin/einstellungen' },
    { done: people, title: 'Mitarbeiter anlegen', text: 'Liste aus Excel einfügen, alle auf einmal.', href: '/admin/mitarbeiter/import' },
    { done: !!org.payroll_email, title: 'Lohnverrechnung eintragen', text: 'Dorthin geht der Export am Monatsende.', href: '/admin/einstellungen' },
    ...(reachable || !people ? [{ done: invited, title: 'Team einladen', text: 'Ein Klick auf „Alle einladen“, jede Person bekommt den Link zur Anmeldung.', href: '/admin/mitarbeiter' }] : [tablet]),
    ...(reachable && pinless ? [tablet] : []),
    ...(orgRules(org).defaultByRoster ? [{ done: planned, title: 'Ersten Dienstplan veröffentlichen', text: 'Daraus kommt die Soll-Zeit deiner Leute.', href: '/admin/dienstplan' }] : []),
    { done: booked, title: 'Erste Zeit erfassen', text: 'Sobald jemand einstempelt, siehst du es hier.', href: '/admin' },
  ];
  const left = steps.filter((s) => !s.done).length;
  if (!left) return null;
  const next = steps.find((s) => !s.done);
  return (
    <Card title="Erste Schritte" action={<HideSteps />} className="mb-4">
      <ol className="divide-y divide-line" data-testid="start-steps">
        {steps.map((s, i) => (
          <li key={s.title} className="py-3 flex items-center gap-3" data-done={s.done}>
            <span className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-sm font-semibold ${s.done ? 'bg-emerald-100 text-emerald-800' : 'border border-line text-muted'}`}>{s.done ? <Check className="w-4 h-4" aria-label="erledigt" /> : i + 1}</span>
            <span className="min-w-0 flex-1">
              <span className={`block text-sm font-medium ${s.done ? 'text-muted' : ''}`}>{s.title}</span>
              {!s.done && <span className="block text-xs text-muted">{s.text}</span>}
            </span>
            {s === next && s.href !== '/admin' && (
              <Link href={s.href} className="btn-primary btn-sm shrink-0">
                Öffnen
              </Link>
            )}
          </li>
        ))}
      </ol>
    </Card>
  );
}
