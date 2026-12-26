import { requireSession, sessionContext } from '@/lib/auth';
import Link from 'next/link';
import { Card, PageHeader } from '@/components/ui';
import { SettingsForm } from './SettingsForm';
import { AllDataPanel } from './AllDataPanel';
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
import { JourneysForm } from './JourneysForm';
import { ExpensesForm } from './ExpensesForm';
import { expenseRules } from '@/domain/expenses';
import { tripRules } from '@/domain/trips';
import { journeyRules } from '@/domain/journeys';
import { HolidayPayForm } from './HolidayPayForm';
import { OvertimeForm } from './OvertimeForm';
import { toISODate } from '@/domain/time';
import { teamRosterOf } from '@/lib/team-roster';
import { handoverOf } from '@/lib/handover-mode';
import { remindsByItself } from '@/lib/reminders';
import { remindsOfVacation } from '@/lib/vacation-auto';
import { getDb } from '@/db/client';
import { fmtDate } from '@/lib/format';
import { orderOf } from '@/lib/orders';
import { trialOf } from '@/lib/trial';
import { accessDays } from '@/lib/access';
import { orgPlaces } from '@/lib/places';

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const s = await requireSession('admin');
  const { rules, theme } = sessionContext(s);
  const [trial, order] = [trialOf(s.org), await orderOf(await getDb(), s.org.id)];
  return (
    <div>
      <PageHeader title="Einstellungen" subtitle="Betrieb, Arbeitszeitregeln, Erscheinungsbild, Lohnarten, Arbeitsorte" />
      <SettingsForm
        org={{ name: s.org.name, legalName: s.org.legal_name ?? '', address: s.org.address ?? '', uidNumber: s.org.uid_number ?? '', contactEmail: s.org.contact_email ?? '', payrollEmail: s.org.payroll_email ?? '', timeZone: s.org.time_zone, slug: s.org.slug }}
        rules={rules}
        theme={theme}
        codes={payrollCodes(s.org)}
        defaultCodes={DEFAULT_PAYROLL_CODES}
        loginUrl={`${env.appUrl}/login?org=${encodeURIComponent(s.org.slug)}`}
      />
      <div className="mt-6 scroll-mt-20" id="ueberstunden">
        <Card title="Überstunden abrechnen">
          <OvertimeForm rules={rules.overtimeAccount ?? null} thisMonth={toISODate(new Date(), s.org.time_zone).slice(0, 7)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="feiertage">
        <Card title="Arbeit an Feiertagen">
          <HolidayPayForm since={rules.holidayPayFrom ?? null} thisMonth={toISODate(new Date(), s.org.time_zone).slice(0, 7)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="erinnerung">
        <Card title="Automatische Erinnerung">
          <RemindForm times={remindsByItself(s.org)} vacation={remindsOfVacation(s.org)} payroll={tellsPayroll(s.org)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="dienstplan">
        <Card title="Dienstplan in der App">
          <TeamRosterForm scope={teamRosterOf(s.org)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="abgeben">
        <Card title="Schicht abgeben">
          <HandoverForm mode={handoverOf(s.org)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="zugang">
        <Card title="Zugang nach dem Austritt">
          <AccessForm days={accessDays(s.org)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="arbeitsorte">
        <Card title="Arbeitsorte">
          <PlacesForm places={orgPlaces(s.org)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="fahrten">
        <Card title="Fahrten und Kilometergeld">
          <TripsForm rules={tripRules(s.org.settings)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="dienstreisen">
        <Card title="Dienstreisen und Taggeld">
          <JourneysForm rules={journeyRules(s.org.settings)} />
        </Card>
      </div>
      <div className="mt-6 scroll-mt-20" id="auslagen">
        <Card title="Auslagen mit Beleg">
          <ExpensesForm rules={expenseRules(s.org.settings)} />
        </Card>
      </div>
      <div className="mt-6">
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
        <AllDataPanel isOwner={s.user.role === 'owner'} />
      </div>
      <div className="mt-6">
        <RetentionPanel isOwner={s.user.role === 'owner'} />
      </div>
    </div>
  );
}
