'use client';
import { useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Pencil, Plus, X } from 'lucide-react';
import { Sheet } from '@/components/Sheet';
import { Badge, Field, Spinner } from '@/components/ui';
import { endOf, journeyWorth, lastDay, MAX_JOURNEY_DAYS, minutesOf, nightsOf, startOf, totalOf, worthOf, type Journey, type JourneyRules } from '@/domain/journeys';
import { fmtAmount } from '@/domain/pay-items';
import { eachDay } from '@/domain/time';
import { useT } from '@/i18n/client';
import { tk, type T } from '@/i18n/core';
import { fmtDate } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import { useAfterTrial } from '@/components/after-trial';

interface Form {
  id?: string;
  fromDate: string;
  fromTime: string;
  toDate: string;
  toTime: string;
  destination: string;
  abroad: boolean;
  country: string;
  purpose: string;
  nights: number;
  meals: Record<string, number>;
}
const toForm = (j: Journey): Form => ({ id: j.id, fromDate: j.fromDate, fromTime: j.fromTime, toDate: j.toDate, toTime: j.toTime, destination: j.destination, abroad: !!j.country, country: j.country ?? '', purpose: j.purpose, nights: j.nights, meals: j.meals });

async function call(method: 'POST' | 'DELETE', body: object): Promise<{ error?: string }> {
  const r = await fetch('/api/journeys', { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await r?.json().catch(() => null);
  return r?.ok ? {} : { error: d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.') };
}
/** "Mo., 02.03., 07:00 – 18:30", or with both days. */
const spanOf = (j: Journey, t: T) => {
  const day = (d: string) => fmtDate(d, { weekday: true, year: false }, t);
  return j.fromDate === j.toDate ? `${day(j.fromDate)}, ${j.fromTime} – ${j.toTime}` : `${day(j.fromDate)}, ${j.fromTime} – ${day(j.toDate)}, ${j.toTime}`;
};

/** The own journeys of a month, and the form for one. */
export function Journeys({ journeys, rules, tz, day, first, last }: { journeys: Journey[]; rules: JourneyRules; tz: string; /** What a new journey is dated. */ day: string; first: string; last: string }) {
  const t = useT();
  const router = useRouter();
  const over = useAfterTrial();
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string; /** Where it is shown. */ month: string } | null>(null);
  const request = useRef('');

  function open(f: Form) {
    request.current = newId();
    setError(null);
    setMessage(null);
    setForm(f);
  }
  const blank = (): Form => ({ fromDate: day, fromTime: '', toDate: day, toTime: '', destination: '', abroad: false, country: '', purpose: '', nights: 0, meals: {} });

  const timed = !!form && !!form.fromDate && !!form.toDate && !!form.fromTime && !!form.toTime && endOf(form) > startOf(form);
  const most = form && form.fromDate && form.toDate ? Math.min(nightsOf(form), MAX_JOURNEY_DAYS) : 0;
  const askNights = !!form && most > 0 && (rules.night > 0 || form.abroad || form.nights > 0);
  const days = timed && nightsOf(form) <= MAX_JOURNEY_DAYS ? [...eachDay(form.fromDate, lastDay(form))] : [];
  // days and nights that a changed date left behind do not count
  const entered = form && { ...form, country: form.abroad ? form.country.trim() || '–' : null, nights: askNights ? Math.min(form.nights, most) : 0, meals: Object.fromEntries(Object.entries(form.meals).filter(([d, n]) => n > 0 && days.includes(d))) };
  const worth = entered && timed ? journeyWorth(entered, rules, tz) : null;

  async function save(e: FormEvent) {
    e.preventDefault();
    if (!form || !entered) return;
    if (!form.fromDate || !form.fromTime || !form.toDate || !form.toTime) return setError(t('Bitte trag Tag und Uhrzeit von Abreise und Rückkehr ein.'));
    if (endOf(form) <= startOf(form)) return setError(t('Das Ende der Dienstreise liegt vor dem Beginn.'));
    if (!form.destination.trim()) return setError(t('Bitte trag ein, wohin die Dienstreise ging.'));
    if (form.abroad && !form.country.trim()) return setError(t('Bitte trag das Land ein.'));
    if (!form.purpose.trim()) return setError(t('Bitte trag ein, wofür die Dienstreise war, z. B. den Kunden.'));
    setBusy(true);
    setError(null);
    const { abroad: _, ...body } = entered;
    const d = await call('POST', { ...body, ...(form.id ? {} : { request: request.current }) });
    setBusy(false);
    if (d.error) {
      setForm((f) => f ?? form); // closed meanwhile: nothing that was entered gets lost
      setError(t.msg(d.error));
      return router.refresh(); // it may have been saved, with only the answer lost
    }
    setForm(null);
    // it stands in the month in which it ended
    const month = lastDay(form).slice(0, 7);
    setMessage({ ok: true, month, text: t('Dienstreise vom {date} gespeichert.', { date: fmtDate(form.fromDate, {}, t) }) });
    if (month !== day.slice(0, 7)) router.push(`/app/dienstreisen?m=${month}`);
    router.refresh();
  }
  async function remove(j: Journey) {
    if (!confirm(t('Dienstreise vom {date} löschen?', { date: fmtDate(j.fromDate, {}, t) }))) return;
    setBusy(true);
    const d = await call('DELETE', { id: j.id });
    setBusy(false);
    setMessage(d.error ? { ok: false, month: day.slice(0, 7), text: t.msg(d.error) } : { ok: true, month: day.slice(0, 7), text: t('Dienstreise vom {date} gelöscht.', { date: fmtDate(j.fromDate, {}, t) }) });
    router.refresh();
  }
  const set = (p: Partial<Form>) => {
    setError(null);
    setForm((f) => f && { ...f, ...p });
  };

  return (
    <div className="space-y-3">
      {journeys.length === 0 && <p className="text-sm text-muted">{rules.on ? t('In diesem Monat ist noch keine Dienstreise eingetragen.') : t('Dienstreisen werden in deinem Betrieb hier nicht eingetragen.')}</p>}
      {journeys.length > 0 && (
        <ul className="divide-y divide-line text-sm" data-testid="journeys">
          {journeys.map((j) => {
            const w = worthOf(j, rules, tz);
            const meals = Object.values(j.meals).reduce((n, m) => n + m, 0);
            return (
              <li key={j.id} className="py-2.5">
                <div className="flex items-start gap-2">
                  <div className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    <div className="font-medium">
                      {j.destination}
                      {j.country && `, ${j.country}`}
                    </div>
                    <div className="tabular-nums">{spanOf(j, t)}</div>
                    <div className="text-muted">
                      {j.purpose}
                      {j.nights > 0 && ` · ${t('Nächte: {n}', { n: j.nights })}`}
                      {meals > 0 && ` · ${t('Bezahlte Essen: {n}', { n: meals })}`}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    {w && <div className={`tabular-nums ${j.refused ? 'line-through text-muted' : ''}`}>{fmtAmount(totalOf(w), 'eur')}</div>}
                    {j.paid && <Badge tone="green">{t('abgerechnet')}</Badge>}
                  </div>
                </div>
                {!w && !j.refused && <p className="text-muted mt-1">{t('Den Betrag für das Ausland trägt das Büro ein.')}</p>}
                {w && !j.paid && !j.refused && minutesOf(j, tz) <= rules.minHours * 60 && <p className="text-muted mt-1">{t('Taggeld gibt es erst, wenn eine Dienstreise länger als {n} Stunden dauert.', { n: rules.minHours })}</p>}
                {j.refused && (
                  <p className="text-red-700 mt-1 [overflow-wrap:anywhere]">
                    {t('Nicht übernommen:')} {j.refused}
                  </p>
                )}
                {!j.paid && !over && (
                  <div className="flex gap-1 -ml-2">
                    <button className="btn-ghost btn-sm" onClick={() => open(toForm(j))} disabled={busy}>
                      <Pencil className="w-4 h-4" /> {t('Bearbeiten')}
                    </button>
                    <button className="btn-ghost btn-sm" onClick={() => remove(j)} disabled={busy} aria-label={t('Dienstreise vom {date} löschen', { date: fmtDate(j.fromDate, {}, t) })}>
                      <X className="w-4 h-4" /> {t('Löschen')}
                    </button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {message?.month === day.slice(0, 7) && (
        <p role="status" className={`text-sm ${message.ok ? 'text-emerald-700' : 'text-red-700'}`}>
          {message.text}
        </p>
      )}
      {rules.on && !over && (
        <button className="btn-primary w-full sm:w-auto" onClick={() => open(blank())} disabled={busy}>
          <Plus className="w-4 h-4" /> {t('Dienstreise eintragen')}
        </button>
      )}
      {form && (
        <Sheet title={form.id ? t('Dienstreise ändern') : t('Dienstreise eintragen')} onClose={() => setForm(null)}>
          <form onSubmit={save} className="space-y-3" noValidate>
            <div className="grid grid-cols-[3fr_2fr] gap-3">
              <Field label={t('Abreise')} htmlFor="journey-from">
                <input id="journey-from" type="date" className="input" value={form.fromDate} min={first} max={last} onChange={(e) => set({ fromDate: e.target.value, ...(form.toDate === form.fromDate || form.toDate < e.target.value ? { toDate: e.target.value } : {}) })} />
              </Field>
              <Field label={t('Uhrzeit')} htmlFor="journey-from-time">
                <input id="journey-from-time" type="time" aria-label={t('Uhrzeit der Abreise')} className="input" value={form.fromTime} onChange={(e) => set({ fromTime: e.target.value })} />
              </Field>
              <Field label={t('Rückkehr')} htmlFor="journey-to">
                <input id="journey-to" type="date" className="input" value={form.toDate} min={form.fromDate || first} max={last} onChange={(e) => set({ toDate: e.target.value })} />
              </Field>
              <Field label={t('Uhrzeit')} htmlFor="journey-to-time">
                <input id="journey-to-time" type="time" aria-label={t('Uhrzeit der Rückkehr')} className="input" value={form.toTime} onChange={(e) => set({ toTime: e.target.value })} />
              </Field>
            </div>
            <Field label={t('Ziel')} htmlFor="journey-destination">
              <input id="journey-destination" className="input" value={form.destination} maxLength={120} placeholder={t('Ort oder Adresse')} onChange={(e) => set({ destination: e.target.value })} />
            </Field>
            <label className="flex items-center gap-2 text-sm min-h-9">
              <input type="checkbox" checked={form.abroad} onChange={(e) => set({ abroad: e.target.checked, ...(e.target.checked || rules.night ? {} : { nights: 0 }) })} /> {t('Im Ausland')}
            </label>
            {form.abroad && (
              <Field label={t('Land')} htmlFor="journey-country">
                <input id="journey-country" className="input" value={form.country} maxLength={60} onChange={(e) => set({ country: e.target.value })} />
              </Field>
            )}
            <Field label={t('Zweck')} htmlFor="journey-purpose">
              <input id="journey-purpose" className="input" value={form.purpose} maxLength={200} placeholder={t('z. B. Montage bei Kunde Huber')} onChange={(e) => set({ purpose: e.target.value })} />
            </Field>
            {askNights && (
              <Field label={t('Nächte ohne Hotelrechnung')} htmlFor="journey-nights" hint={t('Hat die Firma die Unterkunft bezahlt oder gibst du eine Rechnung ab, zählt die Nacht hier nicht.')}>
                <select id="journey-nights" className="input" value={Math.min(form.nights, most)} onChange={(e) => set({ nights: Number(e.target.value) })}>
                  {Array.from({ length: most + 1 }, (_, n) => (
                    <option key={n} value={n}>
                      {n}
                    </option>
                  ))}
                </select>
              </Field>
            )}
            {days.length > 0 && (
              <fieldset>
                <legend className="text-sm font-medium">{t('Bezahlte Mittag- und Abendessen')}</legend>
                <p className="text-sm text-muted mb-2">{t('Nur wenn die Firma oder ein Kunde das Essen bezahlt hat. Frühstück zählt nicht.')}</p>
                <ul className="space-y-2">
                  {days.map((d) => (
                    <li key={d} className="flex items-center justify-between gap-3 text-sm">
                      <span className="tabular-nums">{fmtDate(d, { weekday: true, year: false }, t)}</span>
                      <select className="input !w-24" aria-label={t('Bezahlte Essen am {date}', { date: fmtDate(d, {}, t) })} value={form.meals[d] ?? 0} onChange={(e) => set({ meals: { ...form.meals, [d]: Number(e.target.value) } })}>
                        {[0, 1, 2].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </li>
                  ))}
                </ul>
              </fieldset>
            )}
            {worth && (
              <p className="text-sm tabular-nums" data-testid="journey-amount">
                {t('Taggeld: {amount}', { amount: fmtAmount(worth.day, 'eur') })}
                {worth.night > 0 && (
                  <>
                    <br />
                    {t('Nächtigungsgeld: {amount}', { amount: fmtAmount(worth.night, 'eur') })}
                  </>
                )}
              </p>
            )}
            {form.abroad && <p className="text-sm text-muted">{t('Den Betrag für das Ausland trägt das Büro ein.')}</p>}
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
