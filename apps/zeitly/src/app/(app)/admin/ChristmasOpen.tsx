import { lacksChristmas } from '@/domain/holidays';
import { hasRole, type Session } from '@/lib/auth';
import { orgRules } from '@/lib/org';
import { trialOf } from '@/lib/trial';
import { ChristmasDays } from './ChristmasDays';

/** Where a December is approved or handed to payroll: what 24 and 31 December are has to be said before. */
export function ChristmasOpen({ s, months }: { s: Session; /** those that are not approved yet, 1 to 12 */ months: number[] }) {
  if (trialOf(s.org)?.over || !lacksChristmas(months, s.org.settings.extraHolidays)) return null;
  if (hasRole(s.user, 'admin')) return <ChristmasDays initial={orgRules(s.org).extraHolidays} />;
  return (
    <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3 mb-4" data-testid="christmas-open">
      Für den 24. und 31. Dezember ist noch nicht festgelegt, ob ein halber Tag frei ist. Davon hängen die Stunden im Dezember ab. Festlegen kann es ein Admin unter „Einstellungen“ bei den Arbeitszeitregeln.
    </p>
  );
}
