'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, Repeat, X } from 'lucide-react';
import { Sheet } from '@/components/Sheet';
import { Badge, Field, Spinner } from '@/components/ui';
import { fmtAmount } from '@/domain/pay-items';
import { parseKm, routeOf, tripAmount, VEHICLES, type Trip, type TripRules, type Vehicle } from '@/domain/trips';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { fmtDate, fmtNumber } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import { useAfterTrial } from '@/components/after-trial';

interface Form {
  id?: string;
  date: string;
  origin: string;
  destination: string;
  roundTrip: boolean;
  purpose: string;
  vehicle: Vehicle;
  km: string;
  passengers: number;
  odometer: string;
}
const toForm = (x: Trip): Form => ({ id: x.id, date: x.date, origin: x.origin, destination: x.destination, roundTrip: x.roundTrip, purpose: x.purpose, vehicle: x.vehicle, km: fmtNumber(x.km), passengers: x.passengers, odometer: x.odometer === null ? '' : String(x.odometer) });

async function call(method: 'POST' | 'DELETE', body: object): Promise<{ error?: string }> {
  const r = await fetch('/api/trips', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok ? {} : { error: d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.') };
}

/** The own trips of a month, and the form for one. */
export function Trips({ trips, usual, rules, day, first, last }: { trips: Trip[]; usual: Trip[]; rules: TripRules; /** What a new trip is dated. */ day: string; first: string; last: string }) {
  const t = useT();
  const router = useRouter();
  const over = useAfterTrial();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const request = useRef('');
  const offered = (Object.keys(VEHICLES) as Vehicle[]).filter((v) => rules[v] > 0);

  function open(f: Form) {
    request.current = newId();
    setError(null);
    setMessage(null);
    setForm(f);
  }
  const blank = (): Form => ({ date: day, origin: '', destination: '', roundTrip: true, purpose: '', vehicle: usual[0]?.vehicle ?? offered[0] ?? 'car', km: '', passengers: 0, odometer: '' });

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    const km = parseKm(form.km);
    const odometer = form.odometer.replace(/[.\s]/g, '');
    if (!form.origin.trim() || !form.destination.trim()) return setError(t('Bitte trag ein, wo die Fahrt begonnen hat und wohin sie ging.'));
    if (!form.purpose.trim()) return setError(t('Bitte trag ein, wofür die Fahrt war, z. B. den Kunden.'));
    if (km === null) return setError(t('Bitte trag die Kilometer als Zahl ein, z. B. 24 oder 7,5.'));
    if (odometer && !/^\d{1,7}$/.test(odometer)) return setError(t('Bitte trag den Kilometerstand als ganze Zahl ein oder lass ihn leer.'));
    setBusy(true);
    setError(null);
    const d = await call('POST', { ...form, km, odometer: odometer ? Number(odometer) : null, ...(form.id ? {} : { request: request.current }) });
    setBusy(false);
    if (d.error) {
      setForm((f) => f ?? form); // closed meanwhile: nothing that was entered gets lost
      setError(t.msg(d.error));
      return router.refresh(); // it may have been saved, with only the answer lost
    }
    setForm(null);
    setMessage({ ok: true, text: t('Fahrt vom {date} gespeichert.', { date: fmtDate(form.date, {}, t) }) });
    router.refresh();
  }
  async function remove(x: Trip) {
    if (!confirm(t('Fahrt vom {date} löschen?', { date: fmtDate(x.date, {}, t) }))) return;
    setBusy(true);
    const d = await call('DELETE', { id: x.id });
    setBusy(false);
    setMessage(d.error ? { ok: false, text: t.msg(d.error) } : { ok: true, text: t('Fahrt vom {date} gelöscht.', { date: fmtDate(x.date, {}, t) }) });
    router.refresh();
  }
  const set = (p: Partial<Form>) => {
    setError(null);
    setForm((f) => f && { ...f, ...p });
  };
  const km = form && parseKm(form.km);

  return (
    <div className="space-y-3">
      {trips.length === 0 && <p className="text-sm text-muted">{rules.on ? t('In diesem Monat ist noch keine Fahrt eingetragen.') : t('Fahrten werden in deinem Betrieb hier nicht eingetragen.')}</p>}
      {trips.length > 0 && (
        <ul className="divide-y divide-line text-sm" data-testid="trips">
          {trips.map((x) => (
            <li key={x.id} className="py-2.5">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <div className="font-medium">
                    <span className="tabular-nums">{fmtDate(x.date, { weekday: true, year: false }, t)}</span> · {routeOf(x, t)}
                  </div>
                  <div className="text-muted">
                    {x.purpose} · {fmtNumber(x.km)} km{x.vehicle !== 'car' && ` · ${t(VEHICLES[x.vehicle])}`}
                    {x.passengers > 0 && ` · ${t('Mitfahrende: {n}', { n: x.passengers })}`}
                  </div>
                </div>
                <div className="text-right shrink-0">
                  <div className={`tabular-nums ${x.refused ? 'line-through text-muted' : ''}`}>{fmtAmount(x.amount ?? tripAmount(x, rules), 'eur')}</div>
                  {x.paid && <Badge tone="green">{t('abgerechnet')}</Badge>}
                </div>
              </div>
              {x.refused && (
                <p className="text-red-700 mt-1 [overflow-wrap:anywhere]">
                  {t('Nicht übernommen:')} {x.refused}
                </p>
              )}
              {!x.paid && !over && (
                <div className="flex gap-1 -ml-2">
                  <button className="btn-ghost btn-sm" onClick={() => open(toForm(x))} disabled={busy}>
                    <Pencil className="w-4 h-4" /> {t('Bearbeiten')}
                  </button>
                  <button className="btn-ghost btn-sm" onClick={() => remove(x)} disabled={busy} aria-label={t('Fahrt vom {date} löschen', { date: fmtDate(x.date, {}, t) })}>
                    <X className="w-4 h-4" /> {t('Löschen')}
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {message && (
        <p role="status" className={`text-sm ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      {rules.on && !over && (
        <button className="btn-primary w-full sm:w-auto" onClick={() => open(blank())} disabled={busy}>
          <Plus className="w-4 h-4" /> {t('Fahrt eintragen')}
        </button>
      )}
      {usual.length > 0 && !over && (
        <div>
          <p className="text-sm font-medium mb-1">{t('Noch einmal gefahren?')}</p>
          <ul className="space-y-1" data-testid="usual-trips">
            {usual.map((x) => (
              <li key={x.id}>
                <button className="btn-ghost btn-sm border border-line w-full !justify-start text-left !h-auto py-2" onClick={() => open({ ...toForm(x), id: undefined, date: day, odometer: '' })} disabled={busy}>
                  <Repeat className="w-4 h-4 shrink-0" />
                  <span className="min-w-0 [overflow-wrap:anywhere] whitespace-normal">
                    {routeOf(x, t)} · {fmtNumber(x.km)} km
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {form && (
        <Sheet title={form.id ? t('Fahrt ändern') : t('Fahrt eintragen')} onClose={() => setForm(null)}>
          <form onSubmit={save} className="space-y-3" noValidate>
            <div className="grid grid-cols-2 gap-3">
              <Field label={t('Datum')} htmlFor="trip-date">
                <input id="trip-date" type="date" className="input" value={form.date} min={first} max={last} required onChange={(e) => set({ date: e.target.value })} />
              </Field>
              <Field label={t('Fahrzeug')} htmlFor="trip-vehicle">
                <select id="trip-vehicle" className="input" value={form.vehicle} onChange={(e) => set({ vehicle: e.target.value as Vehicle })}>
                  {[...offered, ...(offered.includes(form.vehicle) ? [] : [form.vehicle])].map((v) => (
                    <option key={v} value={v}>
                      {t(VEHICLES[v])}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Field label={t('Startort')} htmlFor="trip-from">
              <input id="trip-from" className="input" value={form.origin} maxLength={120} placeholder={t('z. B. Büro')} onChange={(e) => set({ origin: e.target.value })} />
            </Field>
            <Field label={t('Ziel')} htmlFor="trip-to">
              <input id="trip-to" className="input" value={form.destination} maxLength={120} placeholder={t('Ort oder Adresse')} onChange={(e) => set({ destination: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2 text-sm min-h-9">
              <input type="checkbox" checked={form.roundTrip} onChange={(e) => set({ roundTrip: e.target.checked })} /> {t('Hin und zurück')}
            </label>
            <Field label={t('Zweck')} htmlFor="trip-purpose">
              <input id="trip-purpose" className="input" value={form.purpose} maxLength={200} placeholder={t('z. B. Montage bei Kunde Huber')} onChange={(e) => set({ purpose: e.target.value })} />
            </Field>
            <Field label={t('Kilometer')} htmlFor="trip-km" hint={form.roundTrip ? t('hin und zurück zusammen') : undefined}>
              <input id="trip-km" className="input" inputMode="decimal" value={form.km} onChange={(e) => set({ km: e.target.value })} />
            </Field>
            {form.vehicle !== 'bike' && (
              <div className="grid grid-cols-2 gap-3">
                <Field label={t('Kilometerstand')} htmlFor="trip-odometer" hint={t('bei der Abfahrt')}>
                  <input id="trip-odometer" className="input" inputMode="numeric" value={form.odometer} onChange={(e) => set({ odometer: e.target.value })} />
                </Field>
                {form.vehicle === 'car' && (
                  <Field label={t('Mitfahrende')} htmlFor="trip-passengers" hint={t('die auch beruflich fahren')}>
                    <select id="trip-passengers" className="input" value={form.passengers} onChange={(e) => set({ passengers: Number(e.target.value) })}>
                      {[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
                        <option key={n} value={n}>
                          {n}
                        </option>
                      ))}
                    </select>
                  </Field>
                )}
              </div>
            )}
            {km !== null && (
              <p className="text-sm" data-testid="trip-amount">
                {t('Kilometergeld: {amount}', { amount: fmtAmount(tripAmount({ vehicle: form.vehicle, km, passengers: form.passengers }, rules), 'eur') })}
              </p>
            )}
            {error && (
              <p role="alert" className="text-sm text-red-700">
                {error}
              </p>
            )}
            <button className="btn-primary w-full" disabled={busy}>
              {busy ? <Spinner /> : t('Speichern')}
            </button>
          </form>
        </Sheet>
      )}
    </div>
  );
}
