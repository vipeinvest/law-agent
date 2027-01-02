import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

/** Sends something and says itself what is left after the trial, or stands here. */
const PAGE_DECIDES = [
  // only shown by a page or component that looks at the trial first
  ...['StepForm', 'TradeForm', 'OvertimeStep', 'HideSteps', 'import/NewPeople', 'ChristmasDays', 'dienstplan/Replacement', 'dienstplan/Staffing', 'dienstplan/FillShifts', 'tag/CrewDayForm', 'schlechtwetter/WeatherDayForm', 'mitarbeiter/EmployeeForm', 'mitarbeiter/[id]/OnboardingPanel', 'mitarbeiter/[id]/RemovePerson', 'mitarbeiter/[id]/VacationAccount'],
  ...['Allowances', 'OpenExpenses', 'OpenJourneys', 'OpenTrips', 'PayItems'].map((x) => `export/${x}`),
  ...['Access', 'Expenses', 'Handover', 'HolidayPay', 'Journeys', 'Overtime', 'Places', 'Remind', 'TeamRoster', 'Trips'].map((x) => `einstellungen/${x}Form`),
].map((x) => `app/(app)/admin/${x}.tsx`).concat(['monat/ConfirmMonth', 'monat/SubmitMonth', 'TimerCard'].map((x) => `app/(app)/app/${x}.tsx`), ['BookDuties', 'CorrectionList', 'EntryForm', 'FillDays', 'PlanAdopt', 'SplitForm'].map((x) => `components/${x}.tsx`));
/** Its route goes on after the trial. */
const STAYS = ['bestellen/OrderForm', 'einstellungen/ClosePanel', 'einstellungen/RetentionPanel', 'export/ExportPanel', 'export/importdatei/FormatEditor', 'mitarbeiter/[id]/RetentionHold'].map((x) => `app/(app)/admin/${x}.tsx`).concat(['profil/CalendarLink', 'profil/LanguageChoice', 'profil/OwnPhone'].map((x) => `app/(app)/app/${x}.tsx`), ['FirmList', 'InviteClients'].map((x) => `app/(app)/firmen/${x}.tsx`), ['components/Logout.tsx', 'components/Notices.tsx']);

it('everything that sends a change knows what is refused after the trial', () => {
  const files = ['app/(app)', 'components'].flatMap((dir) => readdirSync(`src/${dir}`, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.tsx')).map((f) => `${dir}/${f}`));
  const unaware = files.filter((f) => {
    const text = readFileSync(`src/${f}`, 'utf8');
    return /['"](POST|PATCH|PUT|DELETE)['"]/.test(text) && !text.includes('@/components/after-trial');
  });
  expect(unaware.sort()).toEqual([...PAGE_DECIDES, ...STAYS].sort());
});
