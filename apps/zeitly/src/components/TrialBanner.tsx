import Link from 'next/link';
import { getDb } from '@/db/client';
import { env, orderOpen } from '@/lib/env';
import { orderOf } from '@/lib/orders';
import { fmtDate } from '@/lib/format';
import { isAdmin } from '@/lib/auth';
import type { OrgRow, UserRow } from '@/lib/org';
import { TRIAL, trialOf } from '@/lib/trial';
import { toISODate } from '@/domain/time';
import type { Translate } from '@/i18n/core';
import { rich } from '@/i18n/rich';

/** Admins see the end coming; once the trial is over everybody sees why nothing can be entered. */
export async function TrialBanner({ org, user, t }: { org: OrgRow; user: UserRow; t: Translate }) {
  const trial = trialOf(org);
  const admin = isAdmin(user);
  if (!trial || (!trial.over && (!admin || trial.daysLeft > TRIAL.warnDays))) return null;
  const ordered = admin && !!(await orderOf(await getDb(), org.id));
  if (ordered && !trial.over && trial.daysLeft > 3) return null;
  const byApp = admin && !ordered && orderOpen();
  const day = fmtDate(toISODate(trial.endsAt, org.time_zone));
  const contact = (
    <a className="underline font-medium" href={`mailto:${env.operatorEmail}?subject=${encodeURIComponent(`Fairhours für ${org.name}`)}`}>
      {env.operatorEmail}
    </a>
  );
  const order = (
    <Link className="underline font-medium" href="/admin/bestellen">
      {t('Jetzt bestellen')}
    </Link>
  );
  return (
    <div role="status" data-testid="trial-banner" className={`mb-4 rounded-xl px-4 py-3 text-sm ${trial.over ? 'bg-red-50 text-red-900' : 'bg-amber-50 text-amber-900'}`}>
      {trial.over ? (
        <>
          {t('Die Testphase ist seit {day} zu Ende. Ansehen und Exportieren geht weiter, neue Einträge sind gesperrt.', { day })} {byApp ? order : admin ? rich(t, 'Zum Weiterarbeiten schreib an {contact}.', { contact }) : t('Bitte wende dich an deine Firmenleitung.')}
        </>
      ) : ordered ? (
        <>{rich(t, 'Eure Bestellung ist noch nicht bestätigt, Eintragen geht bis {day}. Bei Fragen schreib an {contact}.', { day, contact })}</>
      ) : byApp ? (
        <>
          {t('Die Testphase endet am {day}.', { day })} {order}
        </>
      ) : (
        <>{rich(t, 'Die Testphase endet am {day}. Zum Weiterarbeiten danach schreib an {contact}.', { day, contact })}</>
      )}
      {admin && !ordered && env.priceText && ` ${env.priceText}`}
    </div>
  );
}
