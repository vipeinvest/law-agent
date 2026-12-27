'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Sheet } from '@/components/Sheet';
import { Badge, Card, Field, Spinner } from '@/components/ui';
import { fmtAmount } from '@/domain/pay-items';
import { routeOf, tripAmount, VEHICLES, type Trip, type TripRules } from '@/domain/trips';
import { fmtDate, fmtMonth, fmtNumber } from '@/lib/format';
import type { LateItems, Returned as Item } from '@/lib/pay-items';
import type { OpenTrips as Person } from '@/lib/trips';
import { lateText } from './late';
import { Returned } from './Returned';

const LIMIT = { motor: 'Mehr als 30.000 km in diesem Jahr', bike: 'Mehr als 3.000 km mit dem Fahrrad in diesem Jahr' };

/** Trips of the month that are not with payroll yet: looked at, taken over, or turned down one by one. */
export function OpenTrips({ year, month, people, returned, earlier, log, rules, canEdit }: { year: number; month: number; people: Person[]; returned: Item[]; earlier: string[]; log: { month: boolean; year: boolean }; rules: TripRules; canEdit: boolean }) {
  const router = useRouter();
  // what needs a look first is not picked by itself
  const [chosen, setChosen] = useState<Record<string, boolean>>({});
  const [refusing, setRefusing] = useState<{ trip: Trip; name: string } | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useRef<HTMLParagraphElement>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // a choice counts for the trips that were there
  const keyOf = (p: Person) => [p.userId, ...p.trips.map((t) => t.version)].join(' ');
  const picked = people.filter((p) => p.contract && p.amount > 0 && (chosen[keyOf(p)] ?? !p.typed));

  async function call(body: object): Promise<{ count?: number; late?: LateItems; told?: boolean; error?: string }> {
    setBusy(true);
    setMessage(null);
    setError(null);
    const r = await fetch('/api/admin/trips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (r) router.refresh();
    return r?.ok && d ? d : { error: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.' };
  }
  async function pay() {
    const d = await call({ action: 'pay', year, month, picks: picked.map((p) => ({ userId: p.userId, trips: p.trips.map(({ id, version }) => ({ id, version })), amount: p.amount })) });
    setMessage(d.error ? { ok: false, text: d.error } : { ok: true, text: `Kilometergeld für ${d.count} ${d.count === 1 ? 'Person' : 'Personen'} übernommen. Es steht unter „Zulagen und Prämien“.${lateText(d.late)}` });
  }
  async function reopen(x: Item) {
    const d = await call({ action: 'reopen', id: x.id, refused: x.refused });
    setMessage(d.error ? { ok: false, text: d.error } : { ok: true, text: `${x.text}: ist wieder offen.` });
    setTimeout(() => status.current?.focus()); // the button that was pressed is gone
  }
  async function refuse(e: FormEvent) {
    e.preventDefault();
    if (!refusing) return;
    if (!reason.trim()) return setError('Bitte einen Grund angeben, damit die Person die Fahrt richtigstellen kann.');
    const d = await call({ action: 'refuse', id: refusing.trip.id, version: refusing.trip.version, reason });
    if (d.error) return setError(d.error);
    setMessage({ ok: true, text: `Fahrt von ${refusing.name} zurückgegeben. ${d.told ? 'Die Person weiß Bescheid.' : 'Es ging keine E-Mail hinaus, bitte sag es der Person selbst.'}` });
    setRefusing(null);
  }

  return (
    <Card id="kilometergeld" title="Kilometergeld" className="mt-4 scroll-mt-20">
      <p className="text-sm text-muted mb-3">Fahrten mit dem eigenen Fahrzeug, die noch nicht übernommen sind.{canEdit && ' Mit „Übernehmen“ kommt der Betrag zu den Zulagen und Prämien und damit in die Dateien.'}</p>
      {people.length === 0 && <p className="text-sm">Im {fmtMonth(year, month)} ist nichts offen.</p>}
      <ul className="divide-y divide-line text-sm" data-testid="open-trips">
        {people.map((p) => (
          <li key={p.userId} className="py-2">
            <div className="flex items-start gap-2">
              {canEdit && <input type="checkbox" className="mt-1" aria-label={`Kilometergeld von ${p.name} übernehmen`} checked={picked.includes(p)} disabled={!p.contract || !p.amount} onChange={(e) => setChosen((c) => ({ ...c, [keyOf(p)]: e.target.checked }))} />}
              <details className="min-w-0 flex-1">
                <summary className="cursor-pointer">
                  <span className="font-medium [overflow-wrap:anywhere]">{p.name}</span>{' '}
                  <span className="tabular-nums">
                    {fmtAmount(p.amount, 'eur')} <span className="text-muted">· {p.trips.length === 1 ? '1 Fahrt' : `${p.trips.length} Fahrten`}, {fmtNumber(p.km)} km</span>
                  </span>
                </summary>
                <ul className="mt-2 divide-y divide-line">
                  {p.trips.map((t) => (
                    <li key={t.id} className="py-2">
                      <div className="flex items-start justify-between gap-3">
                        <span className="min-w-0 [overflow-wrap:anywhere]">
                          <span className="tabular-nums">{fmtDate(t.date)}</span> · {routeOf(t)}
                        </span>
                        <span className="tabular-nums shrink-0">{fmtAmount(tripAmount(t, rules), 'eur')}</span>
                      </div>
                      <div className="text-muted [overflow-wrap:anywhere]">
                        {t.purpose} · {fmtNumber(t.km)} km · {VEHICLES[t.vehicle]}
                        {t.passengers > 0 && ` · Mitfahrende: ${t.passengers}`}
                        {t.vehicle !== 'bike' && (t.odometer === null ? ' · ohne Kilometerstand' : ` · Kilometerstand ${t.odometer}`)}
                      </div>
                      {p.twice.includes(t.id) && <Badge tone="amber">gleiche Fahrt mehrmals an diesem Tag</Badge>}
                      {canEdit && (
                        <button
                          className="btn-ghost btn-sm -ml-3 block"
                          disabled={busy}
                          aria-label={`Fahrt vom ${fmtDate(t.date)} von ${p.name} zurückgeben`}
                          onClick={() => {
                            setReason('');
                            setError(null);
                            setRefusing({ trip: t, name: p.name });
                          }}
                        >
                          Zurückgeben
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            </div>
            {!p.contract && (
              <p className="text-red-700 mt-1">
                Für diesen Monat ist kein Vertrag eingetragen.{' '}
                {canEdit && (
                  <a className="underline" href={`/admin/mitarbeiter/${p.userId}?tab=stammdaten`}>
                    Eintritt und Austritt prüfen
                  </a>
                )}
              </p>
            )}
            {p.typed && <p className="text-amber-800 mt-1">Unter „Zulagen und Prämien“ steht für diesen Monat schon Kilometergeld ({p.typed}). Bitte prüfen, ob es für dieselben Fahrten ist.</p>}
            {p.twice.length > 0 && <p className="text-amber-800 mt-1">Eine gleiche Fahrt steht mehrmals am selben Tag. Bitte ansehen, ob sie doppelt eingetragen ist.</p>}
            {p.beyond.map((k) => (
              <p key={k} className="text-amber-800 mt-1">
                {LIMIT[k]}: Was darüber liegt, ist nicht mehr steuerfrei. Bitte mit der Lohnverrechnung klären.
              </p>
            ))}
          </li>
        ))}
      </ul>
      {message && (
        <p ref={status} tabIndex={-1} role="status" className={`text-sm mt-3 ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-3 mt-3">
        {canEdit && people.length > 0 && (
          <button className="btn-primary btn-sm" onClick={pay} disabled={busy || !picked.length}>
            {busy ? <Spinner /> : `${fmtAmount(Math.round(picked.reduce((n, p) => n + p.amount * 100, 0)) / 100, 'eur')} übernehmen`}
          </button>
        )}
        {log.month && (
          <a className="btn-secondary btn-sm" href={`/api/export/trips?year=${year}&month=${month}&all=1`}>
            Fahrtenbuch {fmtMonth(year, month)}
          </a>
        )}
        {log.year && (
          <a className="btn-secondary btn-sm" href={`/api/export/trips?year=${year}&all=1`}>
            {log.month ? `Ganzes Jahr ${year}` : `Fahrtenbuch ${year}`}
          </a>
        )}
      </div>
      <Returned title={returned.length === 1 ? '1 Fahrt ist zurückgegeben' : `${returned.length} Fahrten sind zurückgegeben`} items={returned} onReopen={canEdit ? reopen : null} busy={busy} testId="returned" />
      {earlier.length > 0 && (
        <p className="text-sm text-amber-800 mt-3" data-testid="earlier-trips">
          Offen sind auch Fahrten aus{' '}
          {earlier.slice(-6).map((m, i) => (
            <span key={m}>
              {i > 0 && ', '}
              <a className="underline" href={`/admin/export?m=${m}`}>
                {fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5, 7)))}
              </a>
            </span>
          ))}
          .
        </p>
      )}
      {refusing && (
        <Sheet title="Fahrt zurückgeben" subtitle={`${refusing.name}, ${fmtDate(refusing.trip.date)}: ${routeOf(refusing.trip)}`} onClose={() => setRefusing(null)}>
          <form onSubmit={refuse} className="space-y-3" noValidate>
            <Field label="Grund" htmlFor="trip-reason" hint="Die Person bekommt ihn per E-Mail und kann die Fahrt ändern. Danach steht sie wieder hier.">
              <textarea id="trip-reason" className="input" rows={3} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} data-focus />
            </Field>
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            <button className="btn-primary w-full" disabled={busy}>
              {busy ? <Spinner /> : 'Zurückgeben'}
            </button>
          </form>
        </Sheet>
      )}
    </Card>
  );
}
