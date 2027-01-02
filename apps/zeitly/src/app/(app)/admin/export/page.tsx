import { storedFormat } from '@/domain/payroll-file';
import { setsFormat } from '@/lib/payroll-format';
import { paidOut } from '@/domain/settlement';
import { getDb } from '@/db/client';
import { mayInvite } from '@/lib/adviser';
import { isAdmin, requireSession } from '@/lib/auth';
import { needsApproval, payrollMonth } from '@/lib/export/common';
import { approvalsIn } from '@/lib/export/payroll-files';
import { countsTwice, normalMinutes, paidTwice, twiceText, wageRows } from '@/lib/export/wages';
import { toISODate } from '@/domain/time';
import { onlyHours } from '@/domain/rules';
import { prevMonth } from '@/lib/period';
import { onceOnly, payrollCorrections } from '@/lib/payroll-report';
import Link from 'next/link';
import { LeavingFigures } from '@/components/LeavingCard';
import { leavingIn } from '@/lib/leaving';
import { allowancesOf } from '@/domain/allowances';
import { contractsBetween } from '@/domain/contract';
import { daysWithoutTimes, suggestionsOf } from '@/lib/allowances';
import { listDepartments } from '@/lib/departments';
import { orgPlaces } from '@/lib/places';
import { hasPayItems, knownPayItems, latePayItems, openPayItems, payableUsers, payItems, seesPayItems } from '@/lib/pay-items';
import { fmtAmount } from '@/domain/pay-items';
import { tripRules } from '@/domain/trips';
import { payrollQuestions } from '@/lib/payroll-questions';
import { openTrips } from '@/lib/trips';
import { journeyRules } from '@/domain/journeys';
import { openJourneys } from '@/lib/journeys';
import { expenseRules } from '@/domain/expenses';
import { openExpenses } from '@/lib/expenses';
import { openPayOf } from '@/lib/open-pay';
import { needsNumber } from '@/lib/staff-details';
import { listUsers, visibleUsers } from '@/lib/repo';
import { reducedSickPay, SICK_PAY_NOTE } from '@/lib/sick-pay';
import { subsidyList, toClaim } from '@/lib/sick-subsidy';
import { fmtDate, fmtH, fmtMonth, fmtNumber, fmtRange, PERIOD_LABELS } from '@/lib/format';
import { Badge, Card, PageHeader } from '@/components/ui';
import { monthHref } from '@/lib/month-days';
import { ChristmasOpen } from '../ChristmasOpen';
import { ExportPanel } from './ExportPanel';
import { OpenTrips } from './OpenTrips';
import { OpenJourneys } from './OpenJourneys';
import { OpenExpenses } from './OpenExpenses';
import { PayItems } from './PayItems';
import { PayrollQuestions } from './PayrollQuestions';
import { trialOf } from '@/lib/trial';
import { EnterLink } from '@/components/after-trial';

export const dynamic = 'force-dynamic';

export default async function ExportPage({ searchParams }: { searchParams: { m?: string; zugang?: string; zulagen?: string } }) {
  const s = await requireSession();
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const [dy, dm] = prevMonth(Number(today.slice(0, 4)), Number(today.slice(5, 7)));
  const m = /^\d{4}-\d{2}$/.test(searchParams.m ?? '') ? searchParams.m! : `${dy}-${String(dm).padStart(2, '0')}`;
  const year = Number(m.slice(0, 4));
  const month = Number(m.slice(5, 7));
  const data = await payrollMonth(db, s, year, month);
  const team = await visibleUsers(db, s.user, { includeInactive: true });
  const leaving = await leavingIn(db, s.org, team, year, month, today);
  const offices = isAdmin(s.user) ? (await listUsers(db, s.org.id)).filter((u) => u.role === 'payroll') : [];
  const office = !isAdmin(s.user) || offices.length > 0;
  const added = offices.find((u) => u.id === searchParams.zugang);
  const corrected = await payrollCorrections(db, s);
  const differences = corrected.months.filter((c) => c.rows.length);
  const items = data.items ?? [];
  const subsidy = seesPayItems(s.user) ? await subsidyList(db, s.org, today) : null;
  const reduced = await reducedSickPay(db, s.org, year, month, data.employees.map((e) => e.user.id));
  const allIn = seesPayItems(s.user) && data.employees.some((e) => contractsBetween(e.employment, e.summary.from, e.summary.to).some((c) => c.contract.allIn));
  const claimable = toClaim(subsidy?.cases ?? []);
  const unnoted = claimable.filter((c) => c.state === 'open').length;
  const toCheck = claimable.length - unnoted + (subsidy?.gone.length ?? 0);
  const late = await latePayItems(db, s, { year, month });
  const people = isAdmin(s.user) ? await payableUsers(db, s, year, month) : [];
  const questions = await payrollQuestions(db, s, year, month);
  const asks = s.user.role === 'payroll';
  const edits = isAdmin(s.user) && !trialOf(s.org)?.over; // after the trial it is only read and downloaded
  const travel = tripRules(s.org.settings);
  const trips = seesPayItems(s.user) ? await openTrips(db, s, year, month) : null;
  const journeys = seesPayItems(s.user) ? await openJourneys(db, s, year, month) : null;
  const expenses = seesPayItems(s.user) ? await openExpenses(db, s, year, month) : null;
  const suggestions = isAdmin(s.user) ? await suggestionsOf(db, s.org, data, items) : [];
  // what is not in the files yet; after the trial nothing more can be entered
  const undecided = trialOf(s.org)?.over ? [] : openPayOf({ suggestions, trips, journeys, expenses });
  const once = onceOnly(corrected.months, data);
  // without a rule for overtime, only work on holidays is known to be paid
  const paying = data.employees.some((e) => e.summary.settlement) ? 'Auszahlen' : data.employees.some((e) => e.summary.holidayPaidMinutes) ? 'Feiertagsarbeit' : null;
  const twice = paidTwice(s.org, data);
  const noCode = [...new Set(wageRows(s.org, data).filter((r) => !r.code).map((r) => r.label))];
  // reported and kept: an all-in salary holds them, so there is nothing to pay
  const doubled = data.employees.some((e) => e.summary.overtimeMinutes > 0 && countsTwice(e.summary, e.employment));
  const due = data.employees.filter(needsApproval);
  const noNumber = due.filter((e) => needsNumber(e.user)).map((e) => e.user.name);
  const unnumbered = noNumber.length;
  const approvals = approvalsIn(data, corrected.months);
  const approved = data.employees.filter((e) => e.period && (e.period.status === 'approved' || e.period.status === 'exported')).length;
  return (
    <div>
      <PageHeader title="Export Lohnverrechnung & Buchhaltung" subtitle={`${fmtMonth(year, month)} · ${approved} von ${due.length} Monaten freigegeben`} />
      {added && (
        <p role="status" className="text-sm text-emerald-900 bg-emerald-50 rounded-lg p-3 mb-4 [overflow-wrap:anywhere]" data-testid="payroll-added">
          {added.name} hat jetzt Zugang zu den Exporten. {added.invited_at ? `Die Einladung ging an ${added.email}.` : `Es ging noch keine Einladung an ${added.email}; senden kannst du sie unter „Mitarbeiter“.`}
        </p>
      )}
      <ChristmasOpen s={s} months={approved < due.length ? [month] : []} />
      <ExportPanel year={year} month={month} undecided={undecided} payrollEmail={s.org.payroll_email} canRemember={isAdmin(s.user)} approves={s.user.role !== 'payroll'} program={{ set: !!storedFormat(s.org.settings), may: setsFormat(s.user) }} employees={due.map((e) => ({ id: e.user.id, name: e.user.name, status: e.period?.status ?? 'open' }))} approvals={approvals} items={openPayItems(items, late)} corrections={[...differences.map((c) => `${c.name}, ${fmtMonth(c.year, c.month)}`), ...late.map((i) => `${i.name}, ${fmtMonth(i.year, i.month)}: ${i.label} (Nachtrag)`)]} />
      {unnumbered > 0 && (
        <p className="text-sm text-amber-800 bg-amber-50 rounded-lg p-3 mt-3" data-testid="no-number">
          {unnumbered === 1 ? '1 Person hat' : `${unnumbered} Personen haben`} noch keine Personalnummer{unnumbered <= 5 && `: ${noNumber.join(', ')}`}. Beim CSV-Import kann das Lohnprogramm die Zeilen ohne Nummer keiner Person zuordnen.{' '}
          {edits && (
            <Link className="underline" href="/admin/mitarbeiter/angaben">
              Nummern eintragen
            </Link>
          )}
        </p>
      )}
      {!office && (
        <p className="text-sm text-muted mt-3">
          Deine Steuerberatung kann die Daten auch selbst abholen, ohne etwas ändern zu können. Betreut sie mehrere Firmen mit Fairhours, sieht sie alle in einer Übersicht.{' '}
          <EnterLink className="underline" href="/admin/mitarbeiter/neu?rolle=payroll">
            Zugang anlegen
          </EnterLink>
        </p>
      )}
      {mayInvite(s) && s.user.role !== 'payroll' && (
        <p className="text-sm text-muted mt-3">
          Machst du selbst die Lohnverrechnung für andere Firmen?{' '}
          <Link className="underline" href="/firmen">
            Klienten einladen
          </Link>
        </p>
      )}
      {(asks || questions.length > 0) && <PayrollQuestions year={year} month={month} questions={questions} people={data.employees.map((e) => ({ id: e.user.id, name: e.user.name }))} asks={asks} />}
      {(differences.length > 0 || corrected.waiting.length > 0) && (
        <Card title="Korrekturen zu schon gemeldeten Monaten" className="mt-4">
          <p className="text-sm text-muted mb-2">Diese Monate hatte die Lohnverrechnung schon. Danach wurden sie geändert. Die Differenz steht im Excel und in der E-Mail, für den CSV-Import in der Datei „Korrekturen“.</p>
          {once && <p className="text-sm text-amber-800 mb-2">{once}</p>}
          <ul className="divide-y divide-line text-sm" data-testid="payroll-corrections">
            {differences.map((c) => (
              <li key={c.id} className="py-2">
                <div className="font-medium">
                  {c.name} · {fmtMonth(c.year, c.month)}
                </div>
                <ul className="tabular-nums">
                  {c.rows.map((r) => (
                    <li key={r.label} className="flex flex-wrap justify-between gap-x-3">
                      <span>
                        {r.code && <span className="text-muted">{r.code} </span>}
                        {r.label}
                      </span>
                      <span>
                        <span className="text-muted">
                          {fmtNumber(r.before)} → {fmtNumber(r.after)}
                        </span>{' '}
                        <span className="font-semibold">
                          {r.difference > 0 ? '+' : ''}
                          {fmtNumber(r.difference)} {r.unit === 'Stunden' ? 'h' : 'Tage'}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
            {corrected.waiting.map((c) => (
              <li key={`${c.userId}-${c.year}-${c.month}`} className="py-2">
                {c.name} · {fmtMonth(c.year, c.month)} <span className="text-muted">· wieder geöffnet, die Differenz steht nach der Freigabe fest</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {late.length > 0 && (
        <Card title="Nachträge für frühere Monate" className="mt-4">
          <p className="text-sm text-muted mb-2">Zulagen und Prämien, die noch nicht als gemeldet markiert sind. Sie stehen im Excel im Blatt „Zulagen und Prämien“ und für den CSV-Import in der Datei „Korrekturen“.</p>
          <ul className="divide-y divide-line text-sm" data-testid="late-items">
            {late.map((i) => (
              <li key={i.id} className="py-2 flex flex-wrap justify-between gap-x-3">
                <span>
                  {i.name} · {fmtMonth(i.year, i.month)} · {i.label}
                </span>
                <span className="tabular-nums">{fmtAmount(i.qty, i.unit)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {reduced.length > 0 && (
        <Card title="Krankenstand ohne volles Entgelt" className="mt-4">
          <ul className="divide-y divide-line text-sm" data-testid="reduced-pay">
            {reduced.map((x) => (
              <li key={`${x.userId}-${x.from}`} className="py-2 [overflow-wrap:anywhere]">
                {x.name} · {fmtRange(x.from, x.to)}: {x.pay === 'half' ? 'halbes' : 'kein'} Entgelt für {fmtNumber(x.days)} {x.days === 1 ? 'Arbeitstag' : 'Arbeitstage'}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted mt-2">{SICK_PAY_NOTE}</p>
        </Card>
      )}
      {subsidy && subsidy.cases.length + subsidy.gone.length > 0 && (
        <Card title="Zuschuss der AUVA" className="mt-4">
          <p className="text-sm text-muted">
            {[
              unnoted > 0 && `${unnoted === 1 ? 'Für einen Krankenstand' : `Für ${unnoted} Krankenstände`} über zehn Tage ist noch nicht vermerkt, ob der Zuschuss zur Entgeltfortzahlung beantragt ist.`,
              toCheck > 0 && (toCheck === 1 ? 'Ein Krankenstand hat sich seit dem Vermerk geändert.' : `${toCheck} Krankenstände haben sich seit dem Vermerk geändert.`),
              unnoted + toCheck === 0 && 'Betriebe mit höchstens 50 Beschäftigten bekommen bei Krankheit ab dem elften Tag und nach einem Unfall ab dem ersten einen Teil des Entgelts zurück, wenn sie es beantragen.',
            ].filter(Boolean).join(' ')}{' '}
            <Link className="underline" href="/admin/auva-zuschuss">
              Ansehen
            </Link>
          </p>
        </Card>
      )}
      {allIn && (
        <Card title="All-in" className="mt-4">
          <p className="text-sm text-muted">
            Einmal im Jahr ist zu prüfen, ob das Gehalt die Überstunden deckt.{' '}
            <Link className="underline" href="/admin/all-in">
              All-in prüfen
            </Link>
          </p>
        </Card>
      )}
      {trips && (travel.on || trips.people.length + trips.returned.length + trips.earlier.length > 0) && <OpenTrips key={`trips-${m}`} year={year} month={month} people={trips.people} returned={trips.returned} earlier={trips.earlier} log={trips.log} rules={travel} canEdit={edits} />}
      {journeys && (journeyRules(s.org.settings).on || journeys.people.length + journeys.returned.length + journeys.earlier.length > 0) && <OpenJourneys key={`journeys-${m}`} year={year} month={month} people={journeys.people} returned={journeys.returned} earlier={journeys.earlier} log={journeys.log} canEdit={edits} />}
      {expenses && (expenseRules(s.org.settings).on || expenses.people.length + expenses.earlier.length > 0 || expenses.log.month) && <OpenExpenses key={`expenses-${m}`} year={year} month={month} people={expenses.people} settled={expenses.settled} returned={expenses.returned} earlier={expenses.earlier} log={expenses.log} canEdit={edits} />}
      {seesPayItems(s.user) ? (
        <PayItems
          key={m}
          year={year}
          month={month}
          people={people.map((u) => ({ id: u.id, name: u.name }))}
          items={items}
          known={isAdmin(s.user) ? await knownPayItems(db, s.org.id) : []}
          before={isAdmin(s.user) ? (await payItems(db, s, ...prevMonth(year, month))).filter((i) => !i.allowance).length : 0}
          canEdit={edits}
          startRules={!!searchParams.zulagen}
          allowances={{
            rules: allowancesOf(s.org.settings),
            suggestions,
            untimed: isAdmin(s.user) ? daysWithoutTimes(s.org, data) : [],
            places: orgPlaces(s.org).list,
            departments: isAdmin(s.user) ? (await listDepartments(db, s.org.id)).map(({ id, name }) => ({ id, name })) : [],
          }}
        />
      ) : (
        (await hasPayItems(db, s.org.id, year, month, team.map((u) => u.id))) && <p className="text-sm text-muted mt-4">Für diesen Monat sind auch Zulagen oder Prämien eingetragen. Sie stehen nur in den Dateien, die Admins oder die Lohnverrechnung selbst laden.</p>
      )}
      {data.employees.some((e) => e.summary.badWeatherMinutes) && (
        <p className="text-sm mt-4">
          In diesem Monat sind {fmtH(data.employees.reduce((n, e) => n + (e.summary.badWeatherMinutes ?? 0), 0))} wegen Schlechtwetter ausgefallen. <Link className="text-brand font-medium hover:underline" href={`/admin/schlechtwetter?m=${m}`}>Liste für die BUAK</Link>
        </p>
      )}
      {leaving.length > 0 && (
        <Card title={`Austritte im ${fmtMonth(year, month)}`} className="mt-4">
          <p className="text-sm text-muted mb-2">Für die letzte Abrechnung. Dieselben Werte stehen im Excel im Blatt „Austritte“ und in der E-Mail.</p>
          <ul className="divide-y divide-line">
            {leaving.map((l) => (
              <li key={l.userId} className="py-3">
                <div className="font-medium mb-2">
                  {l.name}, letzter Arbeitstag {fmtDate(l.endDate)}
                </div>
                <LeavingFigures l={l} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {doubled && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 mt-4" data-testid="overtime-twice">
          Die Überstunden in diesen Dateien bleiben zugleich am Zeitkonto stehen. Zahlt ihr sie aus, müssen sie dort abgezogen werden, sonst zählen sie doppelt.{' '}
          {isAdmin(s.user) && (
            <Link className="underline" href="/admin/einstellungen#ueberstunden">
              Monatlich abrechnen lassen
            </Link>
          )}
        </p>
      )}
      {twice.length > 0 && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 mt-4 space-y-1" data-testid="hours-twice">
          {twice.map((x) => (
            <p key={x.wage}>{twiceText(x)}</p>
          ))}
        </div>
      )}
      {noCode.length > 0 && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 mt-4" data-testid="wage-code-missing">
          Ohne Lohnartnummer in den Dateien: {noCode.join(', ')}.{' '}
          {isAdmin(s.user) && (
            <Link className="underline" href="/admin/einstellungen">
              Nummer eintragen
            </Link>
          )}
        </p>
      )}
      <Card id="summen" title="Vorschau Summen" className="mt-4 scroll-mt-20" padded={false}>
        <div className="overflow-x-auto p-2">
          <table className="table table-stack sm:min-w-[640px]">
            <thead>
              <tr>
                <th scope="col">Mitarbeiter:in</th>
                <th scope="col" className="text-right">Soll</th>
                <th scope="col" className="text-right">Ist</th>
                <th scope="col" className="text-right">Normal</th>
                <th scope="col" className="text-right">Mehrarbeit</th>
                <th scope="col" className="text-right">ÜSt 50</th>
                <th scope="col" className="text-right">ÜSt 100</th>
                {paying && <th scope="col" className="text-right">{paying}</th>}
                <th scope="col" className="text-right">Url./KS/ZA</th>
                <th scope="col" className="text-right">Saldo</th>
                <th scope="col">Status</th>
              </tr>
            </thead>
            <tbody>
              {data.employees.map((e) => {
                const x = e.summary;
                const plain = onlyHours(e.employment, x);
                const st = e.period?.status ?? 'open';
                return (
                  <tr key={e.user.id}>
                    <td className="font-medium">
                      <Link className="underline" href={monthHref(e.user.id, year, month, asks)}>
                        {e.user.name}
                      </Link>
                    </td>
                    <td data-label="Soll" className="text-right tabular-nums">{plain ? '–' : fmtH(x.targetMinutes)}</td>
                    <td data-label="Ist" className="text-right tabular-nums">{fmtH(x.workedMinutes)}</td>
                    <td data-label="Normal" className="text-right tabular-nums">{fmtH(normalMinutes(x))}</td>
                    <td data-label="Mehrarbeit" className="text-right tabular-nums">{fmtH(x.mehrarbeitMinutes)}</td>
                    <td data-label="ÜSt 50" className="text-right tabular-nums">{fmtH(x.overtime50Minutes)}</td>
                    <td data-label="ÜSt 100" className="text-right tabular-nums">{fmtH(x.overtime100Minutes)}</td>
                    {paying && <td data-label={paying} className="text-right tabular-nums font-medium">{x.settlement || x.holidayPaidMinutes ? fmtH((x.settlement ? x.settlement.paid50 + x.settlement.paid100 + x.settlement.paidExtra : 0) + (x.holidayPaidMinutes ?? 0) + paidOut(x, 'payout') + paidOut(x, 'payout50')) : '–'}</td>}
                    <td data-label="Url./KS/ZA" className="text-right tabular-nums">
                      {x.absenceDays.vacation}/{x.absenceDays.sick}/{x.absenceDays.time_comp}
                    </td>
                    <td data-label="Saldo" className={`text-right tabular-nums ${plain ? '' : x.balanceEndMinutes < 0 ? 'text-red-700' : 'text-emerald-700'}`}>{plain ? '–' : fmtH(x.balanceEndMinutes, true)}</td>
                    <td className="stack-top">
                      <Badge tone={st === 'approved' || st === 'exported' ? 'green' : st === 'submitted' ? 'blue' : 'gray'}>{PERIOD_LABELS[st]}</Badge>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
