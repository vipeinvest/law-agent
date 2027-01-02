import { Fragment } from 'react';
import Link from 'next/link';
import { requireSession, sessionContext } from '@/lib/auth';
import { fmtDate, fmtDateTime, fmtH, ROLE_LABELS, WEEKDAYS_SHORT } from '@/lib/format';
import { getT, langOf } from '@/i18n/server';
import { calendarLink, isPlanned } from '@/lib/calendar-link';
import { CalendarLink } from './CalendarLink';
import { LanguageChoice } from './LanguageChoice';
import { OwnPhone } from './OwnPhone';
import { rich } from '@/i18n/rich';
import { Logout } from '@/components/Logout';
import { Card, PageHeader } from '@/components/ui';
import { getDb } from '@/db/client';
import { PinControl } from '@/components/TabletPins';
import { hasSeveralAccounts } from '@/lib/firms';
import { env } from '@/lib/env';
import { orgRules } from '@/lib/org';
import { usesClock } from '@/lib/repo';
import { heldBy, listQualifications } from '@/lib/qualifications';
import { averagingWeek } from '@/domain/averaging';
import { contractOn } from '@/domain/contract';
import { addDays, formatMinutes, toISODate } from '@/domain/time';
import { listTablets, pinSince } from '@/lib/tablet';

export const dynamic = 'force-dynamic';

export default async function ProfilePage() {
  const s = await requireSession();
  const t = await getT(s.user);
  const { employment } = sessionContext(s);
  const turn = !!employment.weeks && employment.targetMode !== 'plan';
  // comes when there is work: no week and no days that are agreed
  const onCall = !employment.weeklyMinutes && (!!employment.casual || !!employment.freelance);
  const db = await getDb();
  const several = await hasSeveralAccounts(db, s);
  const atTablet = usesClock(s.user, s.org) && (await listTablets(db, s.org.id)).length > 0;
  const since = atTablet ? await pinSince(db, s.user.id) : null;
  const link = await calendarLink(db, s.user.id);
  const [all, held] = [await listQualifications(db, s.org.id), (await heldBy(db, s.org.id, [s.user.id]))[s.user.id] ?? {}];
  const today = toISODate(new Date(), s.org.time_zone);
  const planned = !!link || (await isPlanned(db, s.user.id));
  const { flexFrame: frame, flexCore: core } = orgRules(s.org);
  return (
    <div>
      <PageHeader title={t('Profil')} subtitle={s.user.email ?? undefined} />
      <div className="grid md:grid-cols-2 gap-4">
        <Card title={t('Sprache')}>
          <LanguageChoice lang={langOf(s.user)} />
        </Card>
        <Card title={t('Meine Daten')}>
          <dl className="text-sm grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted">{t('Name')}</dt>
            <dd>{s.user.name}</dd>
            <dt className="text-muted">{t('Rolle')}</dt>
            <dd>{t(ROLE_LABELS[s.user.role])}</dd>
            <dt className="text-muted">{t('Betrieb')}</dt>
            <dd>
              {s.org.name}
              {several && (
                <>
                  {' · '}
                  <Link className="underline" href="/firmen">
                    {t('Firma wechseln')}
                  </Link>
                </>
              )}
            </dd>
            <dt className="text-muted">{t('Personalnummer')}</dt>
            <dd>{s.user.personnel_no || '–'}</dd>
            <dt className="text-muted">{t('Letzte Anmeldung')}</dt>
            <dd>{fmtDateTime(s.user.last_login_at, s.org.time_zone)}</dd>
          </dl>
          <p className="text-xs text-muted mt-3">{t('Änderungen an Stammdaten nimmt dein Admin vor.')}</p>
          {(s.user.role !== 'payroll' || s.user.phone) && <OwnPhone phone={s.user.phone ?? null} />}
        </Card>
        <Card title={t('Arbeitszeitmodell')}>
          <dl className="text-sm grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            {!onCall && <dt className="text-muted">{t('Wochenstunden')}</dt>}
            {!onCall && <dd>{turn ? t('{time} im Schnitt', { time: fmtH(employment.weeklyMinutes) }) : fmtH(employment.weeklyMinutes)}</dd>}
            {turn ? (
              [t('Diese Woche'), t('Nächste Woche')].map((label, i) => {
                const week = contractOn(employment, addDays(today, i * 7));
                return (
                  <Fragment key={label}>
                    <dt className="text-muted">{label}</dt>
                    <dd data-testid="turn-week">{week.workDays.map((d) => `${t(WEEKDAYS_SHORT[d - 1])} ${formatMinutes(week.dailyPattern![d]!)}`).join(', ')}</dd>
                  </Fragment>
                );
              })
            ) : onCall ? null : (
              <>
                <dt className="text-muted">{t('Arbeitstage')}</dt>
                <dd>{employment.workDays.map((d) => t(WEEKDAYS_SHORT[d - 1])).join(', ')}</dd>
              </>
            )}
            <dt className="text-muted">{t('Erfassung')}</dt>
            <dd>{employment.recordMode === 'full' ? t('Beginn, Ende, Pausen') : `${t('Nur Dauer')} (§ 26 Abs 3 AZG)`}</dd>
            <dt className="text-muted">{t('Gleitzeit')}</dt>
            <dd>
              {employment.gleitzeit ? t('Ja (Normalarbeitszeit bis 10 h)') : t('Nein')}
              {employment.gleitzeit && frame && <span className="block">{t('Rahmen {start}–{end}', frame)}</span>}
              {employment.gleitzeit && core && <span className="block">{t('Kernzeit {start}–{end} ({days})', { ...core, days: core.days.map((d) => t(WEEKDAYS_SHORT[d - 1])).join(', ') })}</span>}
            </dd>
            {employment.readinessWeekMinutes && employment.recordsTime !== false && (
              <>
                <dt className="text-muted">{t('Arbeitsbereitschaft')}</dt>
                <dd>{t('Überstunden erst nach 12 h am Tag und {hours} in der Woche', { hours: fmtH(employment.readinessWeekMinutes) })}</dd>
              </>
            )}
            {averagingWeek(employment) > 0 && employment.recordsTime !== false && (
              <>
                <dt className="text-muted">{t('Durchrechnung')}</dt>
                <dd>{t('Wochen bis {hours} sind normal, Plus und Minus gleichen sich am Zeitkonto aus', { hours: fmtH(averagingWeek(employment)) })}</dd>
              </>
            )}
            <dt className="text-muted">{t('Urlaubsanspruch')}</dt>
            <dd>{t('{n} Arbeitstage / Jahr', { n: employment.vacationDaysPerYear })}</dd>
            <dt className="text-muted">{t('Eintritt')}</dt>
            <dd>{employment.startDate ? fmtDate(employment.startDate) : '–'}</dd>
          </dl>
        </Card>
        {atTablet && (
          <Card title={t('Stempeln am gemeinsamen Tablet')}>
            <PinControl userId={s.user.id} since={since && fmtDateTime(since, s.org.time_zone)} own />
          </Card>
        )}
        {planned && (
          <Card title={t('Schichten im Handykalender')}>
            <CalendarLink since={link && fmtDateTime(link.created_at, s.org.time_zone)} used={link?.used_at ? fmtDateTime(link.used_at, s.org.time_zone) : null} />
          </Card>
        )}
        {Object.keys(held).length > 0 && (
          <Card title={t('Qualifikationen')}>
            <ul className="text-sm space-y-1" data-testid="own-qualifications">
              {all.filter((q) => q.id in held).map((q) => {
                const until = held[q.id];
                return (
                  <li key={q.id} className="[overflow-wrap:anywhere]">
                    {q.name}
                    {until && <span className={until < today ? 'text-red-700' : 'text-muted'}> · {until < today ? t('abgelaufen am {date}', { date: fmtDate(until) }) : t('gültig bis {date}', { date: fmtDate(until) })}</span>}
                  </li>
                );
              })}
            </ul>
            <p className="text-xs text-muted mt-3">{t('Stimmt etwas nicht oder hast du etwas verlängert, sag es bitte deiner Führungskraft.')}</p>
          </Card>
        )}
        <Card title={t('Meine Aufzeichnungen')}>
          <p className="text-sm text-muted mb-3">{t('Du hast jederzeit Anspruch auf deine Arbeitszeitaufzeichnungen (§ 26 Abs 8 AZG) und auf Auskunft nach Art. 15 DSGVO.')}</p>
          <div className="flex flex-wrap gap-2">
            <a className="btn-secondary btn-sm" href="/api/me/export?format=xlsx">
              {t('Alle Buchungen')} (Excel)
            </a>
            <a className="btn-secondary btn-sm" href="/api/me/export?format=zip">
              {t('Datenauskunft')} (ZIP)
            </a>
          </div>
        </Card>
        <Card title={t('Mitteilungen und Dokumente')}>
          <div className="flex flex-wrap gap-2">
            <Link className="btn-secondary btn-sm" href="/app/mitteilungen">
              {t('Mitteilungen ansehen')}
            </Link>
            <Link className="btn-secondary btn-sm" href="/app/dokumente">
              {t('Lohnzettel und Dokumente')}
            </Link>
          </div>
        </Card>
        <Card title={t('Datenschutz & Hilfe')}>
          <ul className="text-sm space-y-1">
            <li>
              <Link className="underline" href="/datenschutz">
                {t('Datenschutzinformation')}
              </Link>
            </li>
            <li>
              <Link className="underline" href="/impressum">
                {t('Impressum / Betreiber')}
              </Link>
            </li>
            <li className="text-muted">
              {rich(t, 'Fragen zur App: {contact}', { contact: <a className="underline" href={`mailto:${env.operatorEmail}`}>{env.operatorEmail}</a> })}
            </li>
          </ul>
          <Logout className="mt-4" button="btn-ghost btn-sm border border-line">{t('Abmelden')}</Logout>
        </Card>
      </div>
    </div>
  );
}
