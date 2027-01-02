import type { ReactNode } from 'react';
import Link from 'next/link';
import { Check } from 'lucide-react';
import type { DbClient } from '@/db/client';
import { Card } from '@/components/ui';
import { allowancesIn, allowancesOf } from '@/domain/allowances';
import { DEFAULT_OVERTIME } from '@/domain/settlement';
import { toISODate } from '@/domain/time';
import { hasDifference } from '@/domain/types';
import { orgRules, type OrgRow } from '@/lib/org';
import { opensUpTo40, weekIsSuggested, weekdaysOnly } from '@/lib/trade';
import { trialOf } from '@/lib/trial';
import { HideSteps } from './HideSteps';
import { KeptList } from './KeptList';
import { OvertimeStep } from './OvertimeStep';
import { StepForm, type StepField } from './StepForm';
import { TradeForm } from './TradeForm';

interface Step {
  done: boolean;
  title: string;
  text: string;
  /** Where it is done; none while something else has to come first. */
  href?: string;
  /** Or what is filled in right there. */
  fields?: StepField[];
  form?: ReactNode;
  /** What came of it, while other steps are still open. */
  result?: string;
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
  const trade = org.settings.trade as string | undefined;
  const count = allowancesIn(allowancesOf(org.settings)).length;
  const tradeText = `${trade === 'Pflege' ? 'Pflege und Betreuung' : trade}. ${count ? `${count === 1 ? 'Eine Zulage wird' : `${count} Zulagen werden`} mitgezählt.` : 'Zulagen sind noch keine angelegt.'} Ändern kannst du sie unter „Export“${trade === 'Handel' && hasDifference(orgRules(org)) ? ', den Beginn der Überstunden (nach 40 Stunden) unter „Einstellungen“' : ''}.${trade === 'Bau' ? ' Ausgefallene Stunden trägst du unter „Schlechtwetter“ ein.' : ''}`;
  const overtime = orgRules(org).overtimeAccount ?? null;
  const overtimeText = `${!overtime ? 'Überstunden werden gemeldet und bleiben am Zeitkonto.' : overtime.overtime === 'pay' ? 'Überstunden werden ausbezahlt.' : `Überstunden werden als Zeit gutgeschrieben, ${overtime.surcharge === 'time' ? 'mit Zuschlag' : 'der Zuschlag wird ausbezahlt'}.`} Ändern kannst du das unter „Einstellungen“.`;
  // what shows the use of it comes first; the entries for the end of the month have time
  const steps: Step[] = [
    { done: people, title: 'Mitarbeiter anlegen', text: 'Namen untereinander schreiben oder die Liste aus Excel einfügen.', href: '/admin/mitarbeiter/import' },
    ...(reachable || !people ? [{ done: invited, title: 'Team einladen', text: 'Ein Klick auf „Alle einladen“, jede Person bekommt den Link zur Anmeldung.', href: people ? '/admin/mitarbeiter' : undefined }] : [tablet]),
    ...(reachable && pinless ? [tablet] : []),
    ...(orgRules(org).defaultByRoster ? [{ done: planned, title: 'Ersten Dienstplan veröffentlichen', text: 'Daraus kommt die Soll-Zeit deiner Leute.', href: people ? '/admin/dienstplan' : undefined }] : []),
    { done: booked, title: 'Erste Zeit erfassen', text: 'Deine Leute tippen auf „Start“, und du siehst es sofort hier.' },
    { done: !!trade, title: 'Branche wählen', text: 'Fairhours zählt dann die Abend-, Samstag- und Nachtstunden mit, für die es bei euch Zuschläge gibt.', form: <TradeForm own={count} upTo40={opensUpTo40(org)} weekOpen={weekIsSuggested(org)} weekdays={weekdaysOnly(org)} />, result: trade && trade !== 'andere' ? tradeText : undefined },
    { done: !!org.settings.overtimeChosen, title: 'Überstunden regeln', text: 'Auszahlen oder Zeitausgleich? Danach rechnet Fairhours jeden Monat von selbst.', form: <OvertimeStep rules={overtime ?? { ...DEFAULT_OVERTIME, from: toISODate(new Date(), org.time_zone).slice(0, 7) }} />, result: overtimeText },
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
            {(s.fields || s.form) && !s.done ? (
              <details className="group min-w-0 flex-1">
                <summary className="flex items-center gap-3 cursor-pointer list-none [&::-webkit-details-marker]:hidden">
                  <Words step={s} />
                  <span className="btn-secondary btn-sm shrink-0 group-open:hidden">{s.form ? 'Wählen' : 'Eintragen'}</span>
                </summary>
                {s.form ?? <StepForm fields={s.fields!} />}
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
    {(!step.done || step.result) && <span className="block text-xs text-muted">{step.done ? step.result : step.text}</span>}
  </span>
);
