import { requireSession, sessionContext } from '@/lib/auth';
import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { SettingsForm } from './SettingsForm';
import { AllDataPanel } from './AllDataPanel';
import { ClosePanel } from './ClosePanel';
import { RetentionPanel } from './RetentionPanel';
import { ApiKeysPanel } from './ApiKeysPanel';
import { DEFAULT_PAYROLL_CODES, payrollCodes } from '@/lib/export/wages';
import { env, orderOpen } from '@/lib/env';
import { PlacesForm } from './PlacesForm';
import { AccessForm } from './AccessForm';
import { RemindForm } from './RemindForm';
import { tellsPayroll } from '@/lib/payroll-ready';
import { TeamRosterForm } from './TeamRosterForm';
import { HandoverForm } from './HandoverForm';
import { TripsForm } from './TripsForm';
import { WeatherForm } from './WeatherForm';
import { JourneysForm } from './JourneysForm';
import { ExpensesForm } from './ExpensesForm';
import { byName } from '@/domain/by-name';
import { expenseRules } from '@/domain/expenses';
import { tripRules } from '@/domain/trips';
import { journeyRules } from '@/domain/journeys';
import { HolidayPayForm } from './HolidayPayForm';
import { OvertimeForm } from './OvertimeForm';
import { toISODate } from '@/domain/time';
import { teamRosterOf } from '@/lib/team-roster';
import { handoverOf } from '@/lib/handover-mode';
import { tellsOfLate } from '@/lib/late';
import { remindsByItself } from '@/lib/reminders';
import { badWeather } from '@/lib/bad-weather';
import { remindsOfVacation } from '@/lib/vacation-auto';
import { getDb } from '@/db/client';
import { listDepartments } from '@/lib/departments';
import { fmtDate } from '@/lib/format';
import { CLOSE_DAYS } from '@/lib/closing';
import { dayOf, orderOf } from '@/lib/orders';
import { trialOf } from '@/lib/trial';
import { accessDays } from '@/lib/access';
import { orgPlaces } from '@/lib/places';
import { ReadAfterTrial } from '@/components/after-trial';

export const dynamic = 'force-dynamic';

/** What stands on this page, by the reason somebody comes for. */
const sections = (contract: boolean, trial: boolean, owner: boolean): Array<[string, Array<[string, string]>]> => [
  ['Firma', [['betrieb', 'Name und Adresse'], ['aussehen', 'Farben und Logo'], ...(contract ? [['vertrag', trial ? 'Testphase' : 'Vertrag'] as [string, string]] : [])]],
  ['Arbeitszeit', [['regeln', 'Regeln und Grenzen'], ['ueberstunden', 'Überstunden'], ['feiertage', 'Feiertage'], ['schlechtwetter', 'Schlechtwetter'], ['erinnerung', 'Erinnerungen']]],
  ['Team', [['dienstplan', 'Dienstplan in der App'], ['abgeben', 'Schicht abgeben'], ['arbeitsorte', 'Arbeitsorte'], ['stempeluhr', 'Stempeluhr'], ['zugang', 'Nach dem Austritt']]],
  ['Unterwegs', [['fahrten', 'Kilometergeld'], ['dienstreisen', 'Taggeld'], ['auslagen', 'Auslagen']]],
  ['Lohn und Daten', [['lohnarten', 'Lohnarten'], ['api', 'Schnittstelle'], ['alle-daten', 'Alles herunterladen'], ['loeschlauf', 'Löschlauf'], ...(owner ? [['firma-loeschen', 'Firma löschen'] as [string, string]] : [])]],
];

export default async function SettingsPage() {
  const s = await requireSession('admin');
  const { rules, theme } = sessionContext(s);
  const db = await getDb();
  const [trial, order, owner] = [trialOf(s.org), await orderOf(db, s.org.id), s.user.role === 'owner'];
  const held = owner ? (await db.query<{ name: string }>(`select name from zt_users where org_id = $1 and retention_hold is not null order by name`, [s.org.id])).rows.sort(byName).map((x) => x.name) : [];
  return (
    <div>
      <PageHeader title="Einstellungen" />
      <nav aria-label="Bereiche" className="card p-4 sm:p-5 mb-6 grid sm:grid-cols-2 lg:grid-cols-5 gap-x-4 gap-y-3 text-sm" data-testid="settings-index">
        {sections(!!(trial || order), !!trial, owner).map(([group, links]) => (
          <div key={group}>
            <div className="font-semibold">{group}</div>
            <ul className="flex flex-wrap gap-x-4 sm:block">
              {links.map(([id, label]) => (
                <li key={id}>
                  <a href={`#${id}`} className="inline-block py-2 sm:py-1 text-muted hover:text-ink underline-offset-2 hover:underline">
                    {label}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </nav>
      <ReadAfterTrial>
        <SettingsForm
          org={{ name: s.org.name, legalName: s.org.legal_name ?? '', address: s.org.address ?? '', uidNumber: s.org.uid_number ?? '', contactEmail: s.org.contact_email ?? '', payrollEmail: s.org.payroll_email ?? '', timeZone: s.org.time_zone, slug: s.org.slug }}
          rules={rules}
          theme={theme}
          codes={payrollCodes(s.org)}
          defaultCodes={DEFAULT_PAYROLL_CODES}
          loginUrl={`${env.appUrl}/login?org=${encodeURIComponent(s.org.slug)}`}
          departments={(await listDepartments(db, s.org.id)).map((d) => ({ id: d.id, name: d.name }))}
        />
      </ReadAfterTrial>
      <div className="mt-6 scroll-mt-20" id="ueberstunden">
        <Card title="Überstunden abrechnen">
          <ReadAfterTrial>
            <OvertimeForm rules={rules.overtimeAccount ?? null} thisMonth={toISODate(new Date(), s.org.time_zone).slice(0, 7)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="feiertage">
        <Card title="Arbeit an Feiertagen">
          <ReadAfterTrial>
            <HolidayPayForm since={rules.holidayPayFrom ?? null} thisMonth={toISODate(new Date(), s.org.time_zone).slice(0, 7)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="schlechtwetter">
        <Card title="Schlechtwetter am Bau">
          <ReadAfterTrial>
            <WeatherForm on={badWeather(s.org)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="erinnerung">
        <Card title="Automatische Erinnerung">
          <ReadAfterTrial>
            <RemindForm times={remindsByItself(s.org)} late={tellsOfLate(s.org)} vacation={remindsOfVacation(s.org)} payroll={tellsPayroll(s.org)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="dienstplan">
        <Card title="Dienstplan in der App">
          <ReadAfterTrial>
            <TeamRosterForm scope={teamRosterOf(s.org)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="abgeben">
        <Card title="Schicht abgeben">
          <ReadAfterTrial>
            <HandoverForm mode={handoverOf(s.org)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="zugang">
        <Card title="Zugang nach dem Austritt">
          <ReadAfterTrial>
            <AccessForm days={accessDays(s.org)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="arbeitsorte">
        <Card title="Arbeitsorte">
          <ReadAfterTrial>
            <PlacesForm places={orgPlaces(s.org)} departments={(await listDepartments(db, s.org.id)).map((d) => ({ id: d.id, name: d.name }))} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="fahrten">
        <Card title="Fahrten und Kilometergeld">
          <ReadAfterTrial>
            <TripsForm rules={tripRules(s.org.settings)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="dienstreisen">
        <Card title="Dienstreisen und Taggeld">
          <ReadAfterTrial>
            <JourneysForm rules={journeyRules(s.org.settings)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="auslagen">
        <Card title="Auslagen mit Beleg">
          <ReadAfterTrial>
            <ExpensesForm rules={expenseRules(s.org.settings)} />
          </ReadAfterTrial>
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="stempeluhr">
        <Card title="Stempeluhr am Tablet">
          <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
            <span className="text-muted">Ein gemeinsames Gerät in Küche, Werkstatt oder Lager. Gestempelt wird mit Name und PIN.</span>
            <Link href="/admin/stempeluhr" className="btn-secondary btn-sm">
              Tablets und PINs
            </Link>
          </div>
        </Card>
      </div>
      <div className="mt-6">
        <ApiKeysPanel isOwner={s.user.role === 'owner'} apiBase={env.appUrl} timeZone={s.org.time_zone} />
      </div>
      {(trial || order) && (
        <div className="mt-6 scroll-mt-20" id="vertrag">
          <Card title={trial ? 'Testphase' : 'Vertrag'}>
            <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
              <span className="text-muted">{order ? `Bestellt am ${fmtDate(toISODate(order.orderedAt, s.org.time_zone))}${trial ? ', noch nicht bestätigt' : ''}.` : `${trial!.over ? 'Zu Ende seit' : 'Läuft bis'} ${fmtDate(toISODate(trial!.endsAt, s.org.time_zone))}. ${orderOpen() ? (s.user.role === 'owner' ? 'Du kannst jederzeit bestellen, alle Daten bleiben.' : 'Bestellen kann die Inhaberin oder der Inhaber, alle Daten bleiben.') : ''}`}</span>
              <Link href="/admin/bestellen" className="btn-secondary btn-sm">
                {order ? 'Bestellung ansehen' : orderOpen() && s.user.role === 'owner' ? 'Bestellen' : 'Mehr dazu'}
              </Link>
            </div>
          </Card>
        </div>
      )}
      <div className="mt-6">
        <AllDataPanel isOwner={owner} />
      </div>
      <div className="mt-6">
        <RetentionPanel isOwner={owner} />
      </div>
      {owner && (
        <div className="mt-6">
          <ClosePanel name={s.org.name} day={s.org.closes_at && dayOf(s.org.closes_at, s.org)} byOperator={s.org.closing_by === 'operator'} contact={!trial || s.org.closing_by === 'operator' ? env.operatorEmail : null} days={CLOSE_DAYS} held={held} />
        </div>
      )}
    </div>
  );
}
