import Link from 'next/link';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { contractOn } from '@/domain/contract';
import { onlyHours } from '@/domain/rules';
import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { evaluateUserMonth, monthDue, prevMonth } from '@/lib/period';
import { balanceToDate } from '@/domain/workday';
import { submittedLabel } from '@/lib/export/common';
import { getTimer, isLockedStatus } from '@/lib/repo';
import { toISODate } from '@/domain/time';
import { getT } from '@/i18n/server';
import { averagingEnd } from '@/domain/averaging';
import { flexLimits } from '@/domain/flex';
import { orgRules } from '@/lib/org';
import { ABSENCE_LABELS, averagingText, flexText, fmtDateTime, fmtDays, fmtH, fmtMonth, fmtNumber, PERIOD_LABELS, fmtDate } from '@/lib/format';
import { Badge, Card, PageHeader, SeverityBadge, Stat } from '@/components/ui';
import { CorrectionList } from '@/components/CorrectionList';
import { SettlementList } from '@/components/SettlementList';
import { settlementLines } from '@/lib/settlement-text';
import { DayList } from '@/components/DayList';
import { DutyCard } from '@/components/DutyCard';
import { ownDuties } from '@/lib/oncall';
import { listTrips } from '@/lib/trips';
import { listJourneys } from '@/lib/journeys';
import { journeyRules, totalOf, worthOf } from '@/domain/journeys';
import { expenseRules, totalOfExpenses } from '@/domain/expenses';
import { listExpenses } from '@/lib/expenses';
import { fmtAmount } from '@/domain/pay-items';
import { kmOf, sumOf, tripRules } from '@/domain/trips';
import { PlanAdopt } from '@/components/PlanAdopt';
import { correctionView, listCorrections } from '@/lib/correction-store';
import { planForDays } from '@/lib/roster';
import { teleworkDays } from '@/lib/telework';
import { missingRuns, partlyCovered } from '@/domain/open-points';
import { lastTimes } from '@/lib/fill-days';
import { missingOf, openRequests, workedUnplanned } from '@/lib/open-points';
import { closedFor } from '@/lib/locks';
import { trialOf } from '@/lib/trial';
import { OpenDays } from './OpenDays';
import { SubmitMonth } from './SubmitMonth';
import { ConfirmMonth } from './ConfirmMonth';
import { countersignedAt, needsCountersign } from '@/lib/countersign';
import { orgPlaces, placeToday } from '@/lib/places';
import { PlacesProvider } from '@/components/places';

export const dynamic = 'force-dynamic';

export default async function MonthPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  const t = await getT(s.user);
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const m = /^\d{4}-\d{2}$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const year = Number(m.slice(0, 4));
  const month = Number(m.slice(5, 7));
  const evaluated = await evaluateUserMonth(db, s.org, s.user, year, month);
  const { summary, period, projects, employment } = evaluated;
  const flex = flexLimits(orgRules(evaluated.org), employment, year, month);
  const evenBy = averagingEnd(orgRules(evaluated.org), employment, year, month);
  const tz = evaluated.org.time_zone;
  const startHint = `${t('Start {time}', { time: fmtH(summary.balanceStartMinutes, true) })}${summary.balanceCorrectionMinutes ? ` · ${t('davon Korrektur Vormonate {time}', { time: fmtH(summary.balanceCorrectionMinutes, true) })}` : ''}`;
  const [py, pm] = prevMonth(year, month);
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const locked = isLockedStatus(period?.status);
  const closed = closedFor(s, period?.status);
  const over = !!trialOf(s.org)?.over; // only to be read
  const monthOver = today > summary.to;
  const signed = countersignedAt(period);
  const status = period?.status ?? 'open';
  const trips = await listTrips(db, s.org.id, summary.from, summary.to, [s.user.id]);
  const rides = trips.filter((x) => !x.refused);
  const back = trips.length - rides.length;
  const allowance = journeyRules(s.org.settings);
  const journeys = await listJourneys(db, s.org.id, summary.from, summary.to, [s.user.id]);
  const returned = journeys.filter((x) => x.refused).length;
  const due = journeys.filter((x) => !x.refused).reduce((n, x) => n + totalOf(worthOf(x, allowance, s.org.time_zone)) * 100, 0) / 100;
  const expenses = await listExpenses(db, s.org.id, summary.from, summary.to, [s.user.id]);
  const sentBack = expenses.filter((x) => x.state === 'refused').length;
  const nonInfo = summary.violations.filter((v) => v.severity !== 'info');
  const isCurrent = today >= summary.from && today <= summary.to;
  const plain = onlyHours(employment, summary);
  const balance = balanceToDate(summary, today);
  const plan = await planForDays(db, s.org, s.user.id, summary.from, summary.to, summary.days.flatMap((d) => d.entries));
  const adoptable = Object.values(plan).filter((day) => day.some((p) => p.adoptable)).length;

  const remoteThisYear = (await teleworkDays(db, s.org, [s.user.id], year, month)).get(s.user.id)?.total ?? 0;
  const missing = locked || over ? [] : missingOf(evaluated, await openRequests(db, s.org.id, year, month), await getTimer(db, s.user.id));
  const corrections = (await listCorrections(db, s.org.id, [s.user.id], { from: summary.from, to: summary.to })).map((c) => correctionView(c, s.user.id, tz, projects, t));
  const free = workedUnplanned(evaluated);
  const range = { from: summary.from, to: summary.to < today ? summary.to : today };

  const duties = await ownDuties(db, s, range.from, range.to);
  return (
    <div>
      <PageHeader
        title={<span className="inline-block first-letter:uppercase">{fmtMonth(year, month, t)}</span>}
        subtitle={
          <span className="inline-flex items-center gap-2">
            <Badge tone={status === 'approved' || status === 'exported' ? 'green' : status === 'submitted' ? 'blue' : 'gray'}>{t(PERIOD_LABELS[status])}</Badge>
            {period?.submitted_at && <span>{t('eingereicht {when}', { when: submittedLabel(evaluated, t)! })}</span>}
          </span>
        }
        action={
          <div className="flex items-center gap-1">
            <Link className="btn-ghost btn-sm" href={`/app/monat?m=${py}-${String(pm).padStart(2, '0')}`} aria-label={t('Voriger Monat')}>
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <Link className="btn-ghost btn-sm" href={`/app/monat?m=${ny}-${String(nm).padStart(2, '0')}`} aria-label={t('Nächster Monat')}>
              <ChevronRight className="w-5 h-5" />
            </Link>
            <a className="btn-secondary btn-sm" href={`/api/export/journal?year=${year}&month=${month}`}>
              <Download className="w-4 h-4" /> PDF
            </a>
          </div>
        }
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-4">
        {!plain && <Stat label={t('Soll')} value={fmtH(summary.targetMinutes)} />}
        <Stat label={t('Ist')} value={fmtH(summary.workedMinutes)} hint={summary.creditMinutes ? t('+ {time} Gutschrift', { time: fmtH(summary.creditMinutes) }) : undefined} />
        {plain ? null : isCurrent ? (
          <Stat label={t('Saldo bis gestern')} value={fmtH(balance, true)} hint={startHint} tone={balance < 0 ? 'bad' : 'good'} />
        ) : (
          <Stat label={t('Saldo Monatsende')} value={fmtH(summary.balanceEndMinutes, true)} hint={startHint} tone={summary.balanceEndMinutes < 0 ? 'bad' : 'good'} />
        )}
        {!plain && <Stat label={t('Überstunden')} value={fmtH(summary.overtimeMinutes)} hint={summary.mehrarbeitMinutes ? t('Mehrarbeit {time}', { time: fmtH(summary.mehrarbeitMinutes) }) : contractOn(employment, summary.to).allIn ? t('All-in: abgegolten') : undefined} />}
      </div>

      {flex && <p className="text-sm text-muted mb-4" data-testid="flex">{flexText(flex, t)}</p>}
      {evenBy && <p className="text-sm text-muted mb-4" data-testid="averaging">{averagingText(evenBy, t)}</p>}
      {free.length > 0 && !employment.freelance && !locked && <p className="text-sm text-muted mb-4" data-testid="unplanned">{t('An {n} Tagen hast du ohne Dienstplan gearbeitet. Bis er nachgetragen ist, zählt dort jede Stunde als Plus.', { n: free.length })}</p>}
      {!plain && employment.recordsTime !== false && summary.days.some((d) => d.beforeAccount && d.workedMinutes > 0) && <p className="text-sm text-muted mb-4" data-testid="before-account">{t('Dein Zeitkonto beginnt am {date}. Zeiten davor stehen im Nachweis, ändern den Saldo aber nicht.', { date: fmtDate(employment.trackingStart!) })}</p>}

      {settlementLines(summary, t).length > 0 && (
        <Card title={t('Überstunden und Zeitkonto')} className="mb-4">
          <SettlementList summary={summary} t={t} />
          {!locked && summary.settlement && <p className="text-xs text-muted mt-2">{isCurrent ? t('Überstunden werden mit Ende des Monats abgerechnet, bis dahin stehen sie im Saldo.') : t('Vorläufig, bis der Monat freigegeben ist.')}</p>}
        </Card>
      )}

      {missing.length > 0 && (
        <PlacesProvider places={orgPlaces(s.org)}>
          <OpenDays runs={missingRuns(summary.days, missing)} planned={adoptable} range={range} projects={projects.filter((p) => p.active).map((p) => ({ id: p.id, code: p.code, name: p.name }))} recordMode={employment.recordMode} place={await placeToday(db, s.org, s.user.id, undefined)} half={partlyCovered(summary.days, missing)} last={await lastTimes(db, s.org, s.user.id, missing)} />
        </PlacesProvider>
      )}

      <div className="grid md:grid-cols-2 gap-4 mb-4">
        <Card title={t('Abwesenheiten & Feiertage')}>
          <dl className="text-sm grid grid-cols-2 gap-y-1">
            {Object.entries(summary.absenceDays)
              .filter(([, n]) => n > 0)
              .map(([k, n]) => (
                <div key={k} className="contents">
                  <dt className="text-muted">{t(ABSENCE_LABELS[k])}</dt>
                  <dd className="text-right font-medium">{k === 'bad_weather' ? fmtH(summary.badWeatherMinutes ?? 0) : fmtDays(n, t)}</dd>
                </div>
              ))}
            <dt className="text-muted">{t('Feiertage')}</dt>
            <dd className="text-right font-medium">{fmtDays(summary.holidayDays, t)}</dd>
            <dt className="text-muted">{t('Arbeitstage gebucht')}</dt>
            <dd className="text-right font-medium">{summary.workedDays}</dd>
            <dt className="text-muted">{t('Reine Telearbeitstage')}</dt>
            <dd className="text-right font-medium">{summary.remoteOnlyDays}</dd>
            {remoteThisYear > summary.remoteOnlyDays && (
              <>
                <dt className="text-muted">{t('Reine Telearbeitstage seit Jänner')}</dt>
                <dd className="text-right font-medium">{remoteThisYear}</dd>
              </>
            )}
            {summary.nightMinutes > 0 && (
              <>
                <dt className="text-muted">{t('Nachtstunden')}</dt>
                <dd className="text-right font-medium">{fmtH(summary.nightMinutes)}</dd>
              </>
            )}
          </dl>
        </Card>
        <Card title={t('Prüfung ({n})', { n: nonInfo.length })}>
          {nonInfo.length === 0 ? (
            <p className="text-sm text-emerald-700">{t('Keine Auffälligkeiten – alle Buchungen entsprechen den eingestellten Regeln.')}</p>
          ) : (
            <ul className="space-y-1.5 text-sm max-h-56 overflow-auto">
              {nonInfo.map((v, i) => (
                <li key={i} className="flex items-start gap-2">
                  <SeverityBadge severity={v.severity} />
                  <span>
                    <a href={`#${v.date}`} className="font-medium tabular-nums underline">
                      {v.date.slice(8, 10)}.{v.date.slice(5, 7)}.
                    </a>{' '}
                    {t.msg(v.message)} <span className="text-muted">({t.msg(v.legalRef)})</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {signed && (
        <p className="card p-4 mb-4 text-sm" role="status">
          {t('Du hast die Zeiten dieses Monats am {date} bestätigt.', { date: fmtDateTime(signed, tz) })}
        </p>
      )}
      {needsCountersign(evaluated) && !over && !corrections.some((c) => c.status === 'open') && (
        <ConfirmMonth
          year={year}
          month={month}
          approvedAt={period!.approved_at!}
          why={period!.countersigned_at ? t('Seit deiner letzten Bestätigung wurde der Monat geöffnet und neu freigegeben.') : evaluated.submission?.by !== 'employee' ? t('{name} hat diesen Monat freigegeben, ohne dass du diese Fassung bestätigt hast.', { name: evaluated.approverName ?? t('Dein Betrieb') }) : evaluated.changedAfterSubmission ? t('Seit du diesen Monat eingereicht hast, wurden Buchungen oder Abwesenheiten geändert.') : t('Seit du diesen Monat eingereicht hast, wurden Soll oder Summen neu berechnet.')}
        />
      )}

      {(status === 'open' || status === 'reopened') && !over && monthDue(evaluated) && (
        <SubmitMonth year={year} month={month} monthOver={monthOver} hasBlocking={summary.violations.some((v) => v.code === 'ENTRY_OPEN' || v.code === 'ENTRY_OVERLAP')} errorCount={summary.errorCount} missing={missing.length} oncall={duties.filter((d) => d.state === 'due').length} />
      )}

      {corrections.length > 0 && (
        <Card title={t('Korrekturanträge')} className="mb-4">
          <CorrectionList items={corrections} />
        </Card>
      )}

      <DutyCard duties={duties} over={over} t={t} />
      {(trips.length > 0 || tripRules(s.org.settings).on) && (
        <Card title={t('Fahrten')} className="mb-4" action={<Link href={`/app/fahrten?m=${m}`} className="btn-ghost btn-sm">{trips.length ? t('Ansehen') : t('Fahrt eintragen')}</Link>}>
          {rides.length > 0 && <p className="text-sm tabular-nums">{`${fmtNumber(kmOf(rides))} km · ${fmtAmount(sumOf(rides, tripRules(s.org.settings)), 'eur')}`}</p>}
          {back > 0 && <p className="text-sm text-red-700">{t('Zurückgegebene Fahrten: {n}. Bitte ansehen und richtigstellen.', { n: back })}</p>}
          {!trips.length && <p className="text-sm text-muted">{t('In diesem Monat ist noch keine Fahrt eingetragen.')}</p>}
        </Card>
      )}
      {(journeys.length > 0 || allowance.on) && (
        <Card title={t('Dienstreisen')} className="mb-4" action={<Link href={`/app/dienstreisen?m=${m}`} className="btn-ghost btn-sm">{journeys.length ? t('Ansehen') : t('Dienstreise eintragen')}</Link>}>
          {due > 0 && <p className="text-sm tabular-nums">{t('Taggeld und Nächtigungsgeld')}: {fmtAmount(due, 'eur')}</p>}
          {returned > 0 && <p className="text-sm text-red-700">{t('Zurückgegebene Dienstreisen: {n}. Bitte ansehen und richtigstellen.', { n: returned })}</p>}
          {journeys.length > returned && !due && <p className="text-sm text-muted">{t('Eingetragene Dienstreisen: {n}', { n: journeys.length - returned })}</p>}
          {!journeys.length && <p className="text-sm text-muted">{t('In diesem Monat ist noch keine Dienstreise eingetragen.')}</p>}
        </Card>
      )}
      {(expenses.length > 0 || expenseRules(s.org.settings).on) && (
        <Card title={t('Auslagen')} className="mb-4" action={<Link href={`/app/auslagen?m=${m}`} className="btn-ghost btn-sm">{expenses.length ? t('Ansehen') : t('Auslage eintragen')}</Link>}>
          {expenses.length > sentBack && <p className="text-sm tabular-nums">{t('Für die Firma bezahlt: {amount}', { amount: fmtAmount(totalOfExpenses(expenses.filter((x) => x.state !== 'refused')), 'eur') })}</p>}
          {sentBack > 0 && <p className="text-sm text-red-700">{t('Zurückgegebene Auslagen: {n}. Bitte ansehen und richtigstellen.', { n: sentBack })}</p>}
          {!expenses.length && <p className="text-sm text-muted">{t('In diesem Monat ist noch keine Auslage eingetragen.')}</p>}
        </Card>
      )}

      <div className="flex items-center justify-between gap-3 mt-6 mb-2">
        <h2 className="font-semibold">{t('Tage')}</h2>
        {adoptable > 0 && !locked && !over && !missing.length && <PlanAdopt from={range.from} to={range.to} label={t('{n} geplante Tage übernehmen', { n: adoptable })} small />}
      </div>
      {closed && !over && <p className="text-sm text-muted mb-2">{t('Der Monat ist abgeschlossen. Stimmt etwas nicht, tippe beim Tag auf den Stift oder das Plus und beantrage eine Korrektur.')}</p>}
      <PlacesProvider places={orgPlaces(s.org)}>
        <DayList plain={plain} days={summary.days} projects={projects} recordMode={employment.recordMode} timeZone={tz} locked={closed || over} today={today} compact plan={plan} ask={!over} corrections={corrections.filter((c) => c.status === 'open')} />
      </PlacesProvider>
    </div>
  );
}
