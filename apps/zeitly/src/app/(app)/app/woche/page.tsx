import Link from 'next/link';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { getDb } from '@/db/client';
import { requireSession, sessionContext } from '@/lib/auth';
import { evaluateUserMonth } from '@/lib/period';
import { closedFor } from '@/lib/locks';
import { rulesOn } from '@/domain/farm';
import { addDays, isoWeekKey, toISODate, weekStart } from '@/domain/time';
import { partlyCovered } from '@/domain/open-points';
import { balanceOf } from '@/domain/workday';
import { getT } from '@/i18n/server';
import { fmtDate, fmtH, fmtMonth } from '@/lib/format';
import { PageHeader, Stat } from '@/components/ui';
import { DayList } from '@/components/DayList';
import { DutyCard } from '@/components/DutyCard';
import { ownDuties } from '@/lib/oncall';
import { FillDays } from '@/components/FillDays';
import { trialOf } from '@/lib/trial';
import { PlanAdopt } from '@/components/PlanAdopt';
import { correctionView, listCorrections } from '@/lib/correction-store';
import { usesRoster } from '@/lib/availability';
import { showsTeamRoster } from '@/lib/team-roster';
import { lastTimes } from '@/lib/fill-days';
import { blankUnplanned, missingOf, openRequests } from '@/lib/open-points';
import { getTimer } from '@/lib/repo';
import { planForDays } from '@/lib/roster';
import { handovers } from '@/lib/handover';
import { swapsOn } from '@/lib/swaps';
import { listPublishedShifts } from '@/lib/repo-v2';
import { PlacesProvider } from '@/components/places';
import { orgPlaces, placeToday } from '@/lib/places';

export const dynamic = 'force-dynamic';

export default async function WeekPage({ searchParams }: { searchParams: { d?: string } }) {
  const s = await requireSession();
  const t = await getT(s.user);
  const { employment, rules } = sessionContext(s);
  const db = await getDb();
  const tz = s.org.time_zone;
  const today = toISODate(new Date(), tz);
  const anchor = /^\d{4}-\d{2}-\d{2}$/.test(searchParams.d ?? '') ? searchParams.d! : today;
  const monday = weekStart(anchor);
  const sunday = addDays(monday, 6);
  const { maxWeeklyMinutes } = rulesOn(rules, monday);
  const months = new Set([monday.slice(0, 7), sunday.slice(0, 7)]);
  const evals = await Promise.all(Array.from(months).map((ym) => evaluateUserMonth(db, s.org, s.user, Number(ym.slice(0, 4)), Number(ym.slice(5, 7)))));
  const days = evals.flatMap((e) => e.summary.days).filter((d) => d.date >= monday && d.date <= sunday).sort((a, b) => (a.date < b.date ? -1 : 1));
  const projects = evals[0].projects;
  const lockedMonths = Array.from(months).filter((_, i) => closedFor(s, evals[i].period?.status));
  // a week can span two months: only the days of a closed month are locked
  const over = !!trialOf(s.org)?.over; // only to be read
  const openDays = over ? [] : days.map((d) => d.date).filter((d) => !lockedMonths.includes(d.slice(0, 7)));
  const worked = days.reduce((a, d) => a + d.workedMinutes, 0);
  const target = days.reduce((a, d) => a + d.targetMinutes, 0);
  const credit = days.reduce((a, d) => a + d.creditMinutes, 0);
  const difference = days.reduce((a, d) => a + balanceOf(d), 0);
  const weekViolations = evals.flatMap((e) => e.summary.weeks).find((w) => w.isoWeek === isoWeekKey(monday))?.violations ?? [];
  const plan = await planForDays(db, s.org, s.user.id, monday, sunday, days.flatMap((d) => d.entries));
  const ahead = sunday >= today && !over ? await listPublishedShifts(db, s.org.id, monday, sunday, s.user.id) : [];
  const [giveAway, swaps] = [await handovers(db, s.org, s.user, ahead), await swapsOn(db, s.org, s.user, ahead)];
  const corrections = (await listCorrections(db, s.org.id, [s.user.id], { from: monday, to: sunday, status: 'open' })).map((c) => correctionView(c, s.user.id, tz, projects, t));
  const requests = (await Promise.all(Array.from(months).map((ym) => openRequests(db, s.org.id, Number(ym.slice(0, 4)), Number(ym.slice(5, 7)))))).flat();
  const timer = await getTimer(db, s.user.id);
  const missing = evals.flatMap((e) => missingOf(e, requests, timer)).filter((d) => openDays.includes(d)).sort();
  const blank = evals.flatMap((e) => blankUnplanned(e, requests)).filter((d) => openDays.includes(d));
  const fillable = [...missing, ...blank].sort();
  const adoptable = openDays.filter((d) => plan[d]?.some((p) => p.adoptable)).length;
  const planned = Object.values(plan).flat().filter((p) => !p.absent).reduce((a, p) => a + Math.max(0, (Number(p.end.slice(0, 2)) * 60 + Number(p.end.slice(3)) - Number(p.start.slice(0, 2)) * 60 - Number(p.start.slice(3)) + 1440) % 1440 - p.breakMinutes), 0);
  // by the contract of the month shown, which may have been another one
  const plain = evals.every((e) => e.employment.freelance);
  const monthName = (ym: string) => fmtMonth(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), t);

  return (
    <div>
      <PageHeader
        title={<span className="inline-block first-letter:uppercase">{t('Woche {n}', { n: isoWeekKey(monday).slice(6) })}</span>}
        subtitle={`${fmtDate(monday)} – ${fmtDate(sunday)}`}
        action={
          <div className="flex items-center gap-1">
            <Link className="btn-ghost btn-sm" href={`/app/woche?d=${addDays(monday, -7)}`} aria-label={t('Vorige Woche')}>
              <ChevronLeft className="w-5 h-5" />
            </Link>
            <Link className="btn-ghost btn-sm" href="/app/woche">
              {t('Heute')}
            </Link>
            <Link className="btn-ghost btn-sm" href={`/app/woche?d=${addDays(monday, 7)}`} aria-label={t('Nächste Woche')}>
              <ChevronRight className="w-5 h-5" />
            </Link>
          </div>
        }
      />
      <div className="grid grid-cols-3 gap-2 sm:gap-3 mb-4">
        <Stat label={t('Ist')} value={fmtH(worked)} hint={credit ? t('+ {time} Gutschrift', { time: fmtH(credit) }) : undefined} />
        {plain ? (
          planned > 0 && <Stat label={t('Dienstplan')} value={fmtH(planned)} />
        ) : (
          <>
            <Stat label={t('Soll')} value={fmtH(target)} hint={planned ? t('Dienstplan {time}', { time: fmtH(planned) }) : undefined} />
            <Stat label={t('Differenz')} value={fmtH(difference, true)} tone={difference < 0 ? 'bad' : 'good'} />
          </>
        )}
      </div>
      {worked - (rules.travelCountsAsWork ? days.reduce((a, d) => a + (d.rideMinutes ?? 0), 0) : 0) > maxWeeklyMinutes && <p className="mb-3 text-sm text-red-800 bg-red-50 border border-red-200 rounded-lg p-3">{t(rules.farm ? 'Die Wochenarbeitszeit überschreitet die Höchstgrenze von {time} (LAG 2021 § 160).' : 'Die Wochenarbeitszeit überschreitet die gesetzliche Höchstgrenze von {time} (AZG § 9).', { time: fmtH(maxWeeklyMinutes) })}</p>}
      {weekViolations.map((v, i) => (
        <p key={i} className="mb-3 text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3">
          {t.msg(v.message)} <span className="text-muted">({t.msg(v.legalRef)})</span>
        </p>
      ))}
      {(over ? [] : lockedMonths).map((ym) => (
        <p key={ym} className="mb-3 text-sm text-muted bg-gray-50 border border-line rounded-lg p-3">
          {openDays.length ? t('{month} ist eingereicht oder freigegeben. Änderungen an diesen Tagen kannst du beim Tag als Korrektur beantragen.', { month: monthName(ym) }) : t('{month} ist eingereicht oder freigegeben. Änderungen kannst du beim Tag als Korrektur beantragen.', { month: monthName(ym) })}
        </p>
      ))}
      {adoptable > 1 && (
        <div className="mb-3 flex items-center justify-between gap-3 text-sm bg-brand-soft border border-brand/20 rounded-lg p-3">
          <span>{t('{n} geplante Tage ohne Buchung. Alles wie geplant gelaufen? Dann mit einem Tipp übernehmen – Abweichungen bitte einzeln nachtragen.', { n: adoptable })}</span>
          <PlanAdopt from={openDays[0]} to={openDays[openDays.length - 1]} label={t('Woche wie geplant übernehmen')} small />
        </div>
      )}
      {monday >= weekStart(today) && (await showsTeamRoster(db, s.org, s.user)) && (
        <p className="mb-3 text-sm">
          <Link href={`/app/dienstplan?w=${monday}`} className="underline">
            {t('Dienstplan des Teams')}
          </Link>
        </p>
      )}
      <DutyCard duties={await ownDuties(db, s, monday, sunday)} daily over={over} t={t} />
      <PlacesProvider places={orgPlaces(s.org)}>
        {fillable.length > 1 && (
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted">{missing.length > 1 ? t('An {n} Tagen fehlen Zeiten oder eine Abwesenheit.', { n: missing.length }) : t('Gearbeitete Tage ohne Dienstplan auf einmal eintragen:')}</span>
            <FillDays days={missing} unsure={blank} half={partlyCovered(days, missing)} last={await lastTimes(db, s.org, s.user.id, fillable)} projects={projects.filter((p) => p.active).map((p) => ({ id: p.id, code: p.code, name: p.name }))} recordMode={employment.recordMode} place={await placeToday(db, s.org, s.user.id, undefined)} />
          </div>
        )}
        <DayList plain={plain} days={days} projects={projects} recordMode={employment.recordMode} timeZone={tz} locked={over} lockedMonths={lockedMonths} today={today} plan={plan} handovers={giveAway} swaps={swaps} ask={!over} corrections={corrections} />
      </PlacesProvider>
      {monday >= weekStart(today) && (await usesRoster(db, s.org.id)) && (
        <p className="text-sm text-muted mt-4">
          {t('Du kannst an einem Tag nicht oder arbeitest gern?')}{' '}
          <Link href="/app/verfuegbarkeit" className="underline">
            {t('Verfügbarkeit eintragen')}
          </Link>
        </p>
      )}
    </div>
  );
}
