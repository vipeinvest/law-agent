import { env } from '@/lib/env';
import { fmtDate } from '@/lib/format';
import { isAdmin } from '@/lib/auth';
import type { OrgRow, UserRow } from '@/lib/org';
import { TRIAL, trialOf } from '@/lib/trial';
import { toISODate } from '@/domain/time';

/** Admins see the end coming; once the trial is over everybody sees why nothing can be entered. */
export function TrialBanner({ org, user }: { org: OrgRow; user: UserRow }) {
  const t = trialOf(org);
  const admin = isAdmin(user);
  if (!t || (!t.over && (!admin || t.daysLeft > TRIAL.warnDays))) return null;
  const day = fmtDate(toISODate(t.endsAt, org.time_zone));
  const contact = (
    <a className="underline font-medium" href={`mailto:${env.operatorEmail}?subject=${encodeURIComponent(`Fairhours für ${org.name}`)}`}>
      {env.operatorEmail}
    </a>
  );
  return (
    <div role="status" data-testid="trial-banner" className={`mb-4 rounded-xl px-4 py-3 text-sm ${t.over ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-900'}`}>
      {t.over ? (
        <>
          Die Testphase ist seit {day} zu Ende. Ansehen und Exportieren geht weiter, neue Einträge sind gesperrt. {admin ? <>Zum Weiterarbeiten schreib an {contact}.</> : 'Bitte wende dich an deine Firmenleitung.'}
        </>
      ) : (
        <>
          Die Testphase endet am {day}. Zum Weiterarbeiten danach schreib an {contact}.
        </>
      )}
    </div>
  );
}
