import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ChevronLeft, ChevronRight, Download } from 'lucide-react';
import { getDb } from '@/db/client';
import { fmtAmount } from '@/domain/pay-items';
import { addDays, monthRange, toISODate } from '@/domain/time';
import { beyondYear, firstTripDay, kmOf, sumOf, tripRules, usualRoutes } from '@/domain/trips';
import { getT } from '@/i18n/server';
import { requireSession } from '@/lib/auth';
import { fmtMonth, fmtNumber } from '@/lib/format';
import { prevMonth } from '@/lib/period';
import { listTrips } from '@/lib/trips';
import { Card, PageHeader } from '@/components/ui';
import { Trips } from './Trips';

export const dynamic = 'force-dynamic';

export default async function TripsPage({ searchParams }: { searchParams: { m?: string } }) {
  const s = await requireSession();
  if (s.user.role === 'payroll') redirect('/admin/export');
  const t = await getT(s.user);
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const m = /^20\d{2}-(0[1-9]|1[0-2])$/.test(searchParams.m ?? '') ? searchParams.m! : today.slice(0, 7);
  const [year, month] = [Number(m.slice(0, 4)), Number(m.slice(5, 7))];
  const { from, to } = monthRange(year, month);
  const rules = tripRules(s.org.settings);
  const trips = await listTrips(db, s.org.id, from, to, [s.user.id]);
  const counted = trips.filter((x) => !x.refused);
  const before = `${year}-01-01`;
  const beyond = beyondYear(await listTrips(db, s.org.id, before, to, [s.user.id]));
  const usual = rules.on ? usualRoutes((await listTrips(db, s.org.id, addDays(today, -180), today, [s.user.id])).filter((x) => !x.refused && rules[x.vehicle] > 0)) : [];
  const [py, pm] = prevMonth(year, month);
  const [ny, nm] = month === 12 ? [year + 1, 1] : [year, month + 1];
  const path = (y: number, mo: number) => `/app/fahrten?m=${y}-${String(mo).padStart(2, '0')}`;
  return (
    <div className="max-w-xl">
      <PageHeader title={t('Fahrten')} subtitle={t('Mit dem eigenen Fahrzeug für die Arbeit')} />
      <div className="flex items-center justify-between gap-3 mb-3">
        <Link href={path(py, pm)} className="btn-ghost btn-sm" aria-label={t('Voriger Monat')}>
          <ChevronLeft className="w-5 h-5" />
        </Link>
        <h2 className="font-semibold">{fmtMonth(year, month, t)}</h2>
        {to < today ? (
          <Link href={path(ny, nm)} className="btn-ghost btn-sm" aria-label={t('Nächster Monat')}>
            <ChevronRight className="w-5 h-5" />
          </Link>
        ) : (
          <span className="w-11" />
        )}
      </div>
      <Card>
        {trips.length > 0 && (
          <p className="text-sm mb-3 tabular-nums" data-testid="trip-sum">
            <strong className="text-lg">{fmtAmount(sumOf(counted, rules), 'eur')}</strong> <span className="text-muted">· {fmtNumber(kmOf(counted))} km</span>
          </p>
        )}
        {beyond.includes('motor') && <p className="text-sm text-amber-800 mb-3">{t('Mit diesem Jahr sind es mehr als 30.000 Kilometer. Was darüber liegt, ist nicht mehr steuerfrei.')}</p>}
        {beyond.includes('bike') && <p className="text-sm text-amber-800 mb-3">{t('Mit dem Fahrrad sind es dieses Jahr mehr als 3.000 Kilometer. Was darüber liegt, ist nicht mehr steuerfrei.')}</p>}
        <Trips key={m} trips={trips.map(({ userId: _, ...x }) => x)} usual={usual} rules={rules} day={today < to ? today : to} first={firstTripDay(today)} last={today} />
      </Card>
      {trips.length > 0 && (
        <a className="btn-secondary btn-sm mt-3" href={`/api/export/trips?year=${year}&month=${month}`}>
          <Download className="w-4 h-4" /> {t('Fahrtenbuch')} (Excel)
        </a>
      )}
      <p className="text-sm text-muted mt-3">{t('Der Weg zwischen Wohnung und Arbeitsplatz zählt nicht als Fahrt für die Arbeit. Stimmen die Angaben, geht das Kilometergeld mit dem Monat an die Lohnverrechnung.')}</p>
    </div>
  );
}
