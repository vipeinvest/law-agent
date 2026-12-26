import { env } from '@/lib/env';
import { fmtDate } from '@/lib/format';
import { isAdmin } from '@/lib/auth';
import type { OrgRow, UserRow } from '@/lib/org';
import { TRIAL, trialOf } from '@/lib/trial';
import { toISODate } from '@/domain/time';
import type { Translate } from '@/i18n/core';
import { rich } from '@/i18n/rich';

/** Admins see the end coming; once the trial is over everybody sees why nothing can be entered. */
export function TrialBanner({ org, user, t }: { org: OrgRow; user: UserRow; t: Translate }) {
  const trial = trialOf(org);
  const admin = isAdmin(user);
  if (!trial || (!trial.over && (!admin || trial.daysLeft > TRIAL.warnDays))) return null;
  const day = fmtDate(toISODate(trial.endsAt, org.time_zone));
  const contact = (
    <a className="underline font-medium" href={`mailto:${env.operatorEmail}?subject=${encodeURIComponent(`Fairhours für ${org.name}`)}`}>
      {env.operatorEmail}
    </a>
  );
  return (
    <div role="status" data-testid="trial-banner" className={`mb-4 rounded-xl px-4 py-3 text-sm ${trial.over ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-900'}`}>
      {trial.over ? (
        <>
          {t('Die Testphase ist seit {day} zu Ende. Ansehen und Exportieren geht weiter, neue Einträge sind gesperrt.', { day })} {admin ? rich(t, 'Zum Weiterarbeiten schreib an {contact}.', { contact }) : t('Bitte wende dich an deine Firmenleitung.')}
        </>
      ) : (
        <>{rich(t, 'Die Testphase endet am {day}. Zum Weiterarbeiten danach schreib an {contact}.', { day, contact })}</>
      )}
      {admin && env.priceText && ` ${env.priceText}`}
    </div>
  );
}
