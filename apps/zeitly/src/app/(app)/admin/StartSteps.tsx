import Link from 'next/link';
import { Check } from 'lucide-react';
import type { DbClient } from '@/db/client';
import { Card } from '@/components/ui';
import { orgRules, type OrgRow } from '@/lib/org';
import { trialOf } from '@/lib/trial';
import { HideSteps } from './HideSteps';
import { KeptList } from './KeptList';
import { StepForm, type StepField } from './StepForm';

interface Step {
  done: boolean;
  title: string;
  text: string;
  /** Where it is done; none while something else has to come first. */
  href?: string;
  /** Or what is filled in right there. */
  fields?: StepField[];
}

/** First steps of a company that registered itself. What is done comes from the data, nobody ticks anything. */
export async function StartSteps({ db, org }: { db: DbClient; org: OrgRow }) {
  if (org.plan !== 'trial' || trialOf(org)?.over || org.settings.startHidden) return null;
  const { rows } = await db.query<{ people: boolean; reachable: boolean; invited: boolean; pinless: boolean; planned: boolean; booked: boolean }>(
    `select exists (select 1 from zt_users where org_id = $1 and deleted_at is null and role not in ('owner','payroll')) as people,
            exists (select 1 from zt_users where org_id = $1 and deleted_at is null and role not in ('owner','payroll') and email is not null) as reachable,
            exists (select 1 from zt_users where org_id = $1 and deleted_at is null and role not in ('owner','payroll') and coalesce(invited_at, last_login_at) is not null) as invited,
            exists (select 1 from zt_users u where org_id = $1 and deleted_at is null and active and email is null and not exists (select 1 from zt_pins p where p.user_id = u.id) and not exists (select 1 from zt_join_links l where l.user_id = u.id)) as pinless,
            exists (select 1 from zt_shifts where org_id = $1 and status = 'published') as planned,
            exists (select 1 from zt_time_entries where org_id = $1 and deleted_at is null) or exists (select 1 from zt_timers where org_id = $1) as booked`,
    [org.id],
  );
  const { people, reachable, invited, pinless, planned, booked } = rows[0];
  const tablet: Step = { done: people && !pinless, title: reachable ? 'Zugang ohne E-Mail-Adresse' : 'Team einladen', text: 'Schick jeder Person einen Link per WhatsApp, oder vergib unter „Stempeluhr“ PINs für ein gemeinsames Tablet.', href: '/admin/mitarbeiter' };
  // what shows the use of it comes first; the entries for the end of the month have time
  const steps: Step[] = [
    { done: people, title: 'Mitarbeiter anlegen', text: 'Namen untereinander schreiben oder die Liste aus Excel einfügen.', href: '/admin/mitarbeiter/import' },
    ...(reachable || !people ? [{ done: invited, title: 'Team einladen', text: 'Ein Klick auf „Alle einladen“, jede Person bekommt den Link zur Anmeldung.', href: people ? '/admin/mitarbeiter' : undefined }] : [tablet]),
    ...(reachable && pinless ? [tablet] : []),
    ...(orgRules(org).defaultByRoster ? [{ done: planned, title: 'Ersten Dienstplan veröffentlichen', text: 'Daraus kommt die Soll-Zeit deiner Leute.', href: people ? '/admin/dienstplan' : undefined }] : []),
    { done: booked, title: 'Erste Zeit erfassen', text: 'Deine Leute tippen auf „Start“, und du siehst es sofort hier.' },
    { done: !!org.address, title: 'Firmendaten ergänzen', text: 'Name und Adresse stehen auf den Arbeitszeitnachweisen.', fields: [{ name: 'legalName', label: 'Firma laut Firmenbuch oder Gewerbeschein', value: org.legal_name || org.name }, { name: 'address', label: 'Adresse', value: '' }] },
    { done: !!org.payroll_email, title: 'Lohnverrechnung eintragen', text: 'Dorthin geht der Export am Monatsende.', fields: [{ name: 'payrollEmail', label: 'E-Mail der Lohnverrechnung oder Steuerberatung', value: '', type: 'email' }] },
  ];
  if (steps.every((s) => s.done)) return <KeptList />;
  const next = steps.find((s) => !s.done && s.href);
  return (
    <>
    <KeptList />
    <Card title="Erste Schritte" action={<HideSteps />} className="mb-4">
      <ol className="divide-y divide-line" data-testid="start-steps">
        {steps.map((s, i) => (
          <li key={s.title} className="py-3 flex items-start gap-3" data-done={s.done}>
            <span className={`shrink-0 w-7 h-7 rounded-full flex items-center justify-center text-sm font-semibold ${s.done ? 'bg-emerald-100 text-emerald-800' : 'border border-line text-muted'}`}>{s.done ? <Check className="w-4 h-4" aria-label="erledigt" /> : i + 1}</span>
            {s.fields && !s.done ? (
              <details className="group min-w-0 flex-1">
                <summary className="flex items-center gap-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  <Words step={s} />
                  <span className="btn-secondary btn-sm shrink-0 group-open:hidden">Eintragen</span>
                </summary>
                <StepForm fields={s.fields} />
              </details>
            ) : (
              <>
                <Words step={s} />
                {!s.done && s.href && (
                  <Link href={s.href} className={`${s === next ? 'btn-primary' : 'btn-secondary'} btn-sm shrink-0`} aria-label={`${s.title}: öffnen`}>
                    Öffnen
                  </Link>
                )}
              </>
            )}
          </li>
        ))}
      </ol>
    </Card>
    </>
  );
}

const Words = ({ step }: { step: Step }) => (
  <span className="min-w-0 flex-1">
    <span className={`block text-sm font-medium ${step.done ? 'text-muted' : ''}`}>{step.title}</span>
    {!step.done && <span className="block text-xs text-muted">{step.text}</span>}
  </span>
);
