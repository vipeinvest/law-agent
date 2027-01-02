'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Field, Spinner, Stat } from '@/components/ui';
import { parseDays } from '@/domain/hours';
import { fmtDate, fmtDays, fmtNumber, ofDays, vacationParts } from '@/lib/format';
import type { OrgRules } from '@/domain/types';
import { reminderState } from '@/lib/reminder-state';
import type { VacationBooking, VacationSwitch, VacationYear } from '@/lib/vacation';
import type { VacationReminder } from '@/lib/vacation-reminders';

const round = (n: number) => Math.round(n * 100) / 100;

export function VacationAccount({ building, firstYear, userId, name, years, change, unpaid, bookings, reminders, timeZone, canEdit, today }: { /** A building company: the BUAK keeps the vacation of its workers. */ building: boolean; firstYear: OrgRules['firstYearVacation']; userId: string; name: string; years: VacationYear[]; /** Open days still to be converted, see vacationSwitch. */ change: VacationSwitch | null; /** A long time without pay, see unpaidShare. */ unpaid: { from: string; to: string; days: number } | null; bookings: VacationBooking[]; reminders: VacationReminder[]; timeZone: string; canEdit: boolean; today: string }) {
  const router = useRouter();
  const year = Number(today.slice(0, 4));
  const now = years.find((y) => y.year === year) ?? years[0]; // after the last day of work: its year
  const unknown = !now.start && now.carryOver === null;
  const [kind, setKind] = useState<VacationBooking['kind']>(unknown ? 'start' : 'correction');
  const [v, setV] = useState({ month: today.slice(0, 7), date: today, days: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(method: string, url: string, body?: object): Promise<boolean> {
    setBusy(true);
    setMsg(null);
    const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: body && JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setBusy(false);
    setMsg(res?.ok ? { ok: true, text: 'Gespeichert.' } : { ok: false, text: d?.error || 'Nicht gespeichert: Keine Verbindung zum Server.' });
    if (res?.ok) router.refresh();
    return !!res?.ok;
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    const days = parseDays(v.days);
    if (days === null || (kind === 'correction' && days === 0)) {
      document.getElementById('va-days')?.focus();
      return setMsg({ ok: false, text: 'Nicht gespeichert: Bitte die Tage als Zahl angeben, z. B. 12,5 oder -3.' });
    }
    if (await send('POST', '/api/admin/vacation', { userId, kind, date: kind === 'start' ? `${v.month}-01` : v.date, days, note: v.note || null })) {
      setV({ ...v, days: '', note: '' });
      setKind('correction');
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 sm:gap-3">
        <Stat label="Urlaub offen" value={now.unknown ? '–' : fmtDays(now.left)} hint={now.unknown ? 'Stand noch nicht eingetragen' : `${ofDays(now.available - now.after)} ${now.year}`} tone={now.left < 0 && !now.unknown ? 'warn' : 'default'} />
        <Stat label="Genommen" value={fmtDays(now.taken)} hint={now.start && !now.start.date.endsWith('-01-01') ? `seit ${fmtDate(now.start.date)}` : now.year === year ? 'bis heute' : String(now.year)} />
        <Stat label="Genehmigt" value={fmtDays(now.ahead)} hint="ab morgen" />
        <Stat label="Beantragt" value={fmtDays(now.requested)} hint="noch offen" />
      </div>
      {unknown && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3" data-testid="vacation-unknown">
          Übertrag aus Vorjahren ist nicht eingetragen. {now.year} zählt deshalb nur der Jahresanspruch, und mit 1. Jänner beginnt das Konto neu.{canEdit ? ' Trage unten ein, wie viel offen ist, ab dann läuft das Konto über die Jahre weiter.' : ' Den Stand kann ein Admin eintragen.'}
        </p>
      )}
      {now.old > 0 && (
        <p className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3" data-testid="vacation-old">
          {fmtDays(now.old)} {now.old === 1 || now.old === 0.5 ? 'stammt' : 'stammen'} aus {now.year - 2} oder früher und {now.old === 1 || now.old === 0.5 ? 'kann' : 'können'} {now.past > 0 ? '' : `mit Ende ${now.year} `}verjähren (§ 4 Abs 5 UrlG). Das gilt nur, wenn {name} rechtzeitig aufgefordert wurde, den Urlaub zu nehmen. {now.past > 0 && `${fmtDays(now.past)} davon aus ${now.year - 3} oder früher. `}Fairhours streicht nichts von selbst; was verjährt ist, buchst du unten als Korrektur aus.
        </p>
      )}
      {change && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2" data-testid="vacation-switch">
          <p>
            Seit {fmtDate(change.from)} sind es {change.after} statt {change.before} Arbeitstage pro Woche. Am Tag davor waren {fmtDays(change.open)} offen. Damit es gleich viele Wochen bleiben, werden daraus {fmtDays(round(change.open + change.days))}.
          </p>
          {change.days < 0 && <p>Kläre das vorher mit der Lohnverrechnung: Urlaub, der vor dem Wechsel nicht genommen werden konnte, darf nicht einfach weniger werden.</p>}
          {canEdit ? (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => send('POST', '/api/admin/vacation', { userId, kind: 'correction', reason: 'workdays', date: change.from, days: change.days, note: `Umgerechnet von ${change.before} auf ${change.after} Arbeitstage pro Woche` })}>
                {change.days > 0 ? '+' : '−'}{fmtNumber(Math.abs(change.days))} Tage als Korrektur eintragen
              </button>
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => send('POST', '/api/admin/vacation', { userId, kind: 'correction', reason: 'workdays', date: change.from, days: 0, note: `Nicht umgerechnet: ${change.before} auf ${change.after} Arbeitstage pro Woche` })}>
                Nicht umrechnen
              </button>
            </div>
          ) : (
            <p>Eintragen kann das ein Admin.</p>
          )}
        </div>
      )}
      {unpaid && (
        <div className="text-sm text-amber-800 bg-amber-50 border border-amber-200 rounded-lg p-3 space-y-2" data-testid="vacation-unpaid">
          <p>
            Unbezahlt abwesend von {fmtDate(unpaid.from)} bis {fmtDate(unpaid.to)}. Bei Elternkarenz steht für diese Zeit kein Urlaub zu (§ 15f MSchG), das wären {fmtDays(-unpaid.days)} weniger. Bei anderem unbezahltem Urlaub gilt das nur, wenn es vereinbart ist. Bitte mit der Lohnverrechnung klären.
          </p>
          {canEdit && (
            <div className="flex flex-wrap gap-2">
              <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => send('POST', '/api/admin/vacation', { userId, kind: 'correction', reason: 'unpaid', date: unpaid.from, days: unpaid.days, note: `Anteil für die Zeit ohne Entgelt bis ${fmtDate(unpaid.to)}` })}>
                −{fmtNumber(-unpaid.days)} Tage als Korrektur eintragen
              </button>
              <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => send('POST', '/api/admin/vacation', { userId, kind: 'correction', reason: 'unpaid', date: unpaid.from, days: 0, note: `Keine Kürzung für die Zeit ohne Entgelt bis ${fmtDate(unpaid.to)}` })}>
                Nicht kürzen
              </button>
            </div>
          )}
        </div>
      )}
      <Card title="Verlauf">
        <ul className="divide-y divide-line text-sm" data-testid="vacation-years">
          {years.map((y) => (
            <li key={y.year} className="py-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <div>
                <span className="font-medium">{y.year}</span>
                <div className="text-muted">
                  {vacationParts(y)}
                  {y.taken > 0 && ` · ${fmtDays(y.taken)} genommen`}
                  {y.ahead > 0 && ` · ${fmtDays(y.ahead)} genehmigt`}
                  {y.requested > 0 && ` · ${fmtDays(y.requested)} beantragt`}
                </div>
              </div>
              <span className={`tabular-nums font-semibold ${y.left < 0 && !y.unknown ? 'text-amber-800' : ''}`}>{y.unknown ? 'Stand fehlt' : y.left < 0 ? `${fmtDays(-y.left)} zu viel` : `${fmtDays(y.left)} offen`}</span>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted mt-2">Das Urlaubsjahr ist das Kalenderjahr. {firstYear === 'months' ? 'Im Eintrittsjahr zählt bei Eintritt ab 2. Juli ein Zwölftel je begonnenem Monat, sonst der volle Anspruch.' : 'Im Eintrittsjahr zählt der volle Jahresanspruch; das lässt sich in den Einstellungen ändern.'} Ist ein Austritt eingetragen, zählt der Anteil bis zum letzten Arbeitstag.{building && ' Bei Arbeiter:innen am Bau führt die BUAK das Urlaubskonto, auch mit Wochen aus anderen Baufirmen. Ihr Stand gilt; weicht er ab, trag ihn unten ein.'}</p>
      </Card>
      {reminders.length > 0 && (
        <Card title="Hinweise auf alten Urlaub">
          <ul className="divide-y divide-line text-sm" data-testid="vacation-reminders">
            {reminders.map((r) => (
              <li key={r.id} className="py-2">
                <span className="font-medium">
                  {fmtDays(r.days)} aus {r.year - 2} oder früher
                </span>
                <span className="block text-muted">
                  {reminderState(r, timeZone)}
                  {r.from && ` · von ${r.from}`}
                </span>
                <details className="mt-1">
                  <summary className="cursor-pointer text-muted">Text ansehen</summary>
                  <p className="whitespace-pre-line mt-1">{r.text}</p>
                </details>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {(canEdit || bookings.length > 0) && (
        <Card title="Stand und Korrekturen">
          {bookings.length > 0 && (
            <ul className="divide-y divide-line text-sm mb-4" data-testid="vacation-bookings">
              {bookings.map((b) => (
                <li key={b.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <div>
                    <div className="font-medium">
                      {b.kind === 'start' ? `Stand ${fmtDate(b.date)}: ${fmtDays(b.days)}` : `${fmtDate(b.date)}: ${b.days > 0 ? '+' : '−'}${fmtNumber(Math.abs(b.days))} ${Math.abs(b.days) === 1 ? 'Tag' : 'Tage'}`}
                    </div>
                    {b.note && <div className="text-xs text-muted">{b.note}</div>}
                  </div>
                  {canEdit && (
                    <button type="button" className="btn-ghost btn-sm" disabled={busy} aria-label={`Eintrag vom ${fmtDate(b.date)} entfernen`} onClick={() => confirm('Diesen Eintrag entfernen? Das Urlaubskonto wird neu berechnet.') && send('DELETE', `/api/admin/vacation?id=${b.id}`)}>
                      Entfernen
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {canEdit && (
            <form onSubmit={submit} className="space-y-3">
              <div className="flex flex-wrap gap-x-4 text-sm">
                <label className="flex items-center gap-2 min-h-[2.75rem]">
                  <input type="radio" name="va-kind" checked={kind === 'start'} onChange={() => setKind('start')} /> Stand am Monatsersten
                </label>
                <label className="flex items-center gap-2 min-h-[2.75rem]">
                  <input type="radio" name="va-kind" checked={kind === 'correction'} onChange={() => setKind('correction')} /> Korrektur
                </label>
              </div>
              <div className="grid sm:grid-cols-3 gap-3 items-start">
                {kind === 'start' ? (
                  <Field label="Am Ersten von" htmlFor="va-month" hint="Urlaub ab diesem Tag wird noch abgezogen, auch schon genehmigter. Urlaub davor nicht mehr.">
                    <input id="va-month" type="month" className="input" value={v.month} onChange={(e) => setV({ ...v, month: e.target.value })} required pattern="\d{4}-\d{2}" />
                  </Field>
                ) : (
                  <Field label="Datum" htmlFor="va-date">
                    <input id="va-date" type="date" className="input" value={v.date} onChange={(e) => setV({ ...v, date: e.target.value })} required />
                  </Field>
                )}
                <Field label={kind === 'start' ? 'Offene Tage' : 'Tage (+ oder −)'} htmlFor="va-days" hint={kind === 'start' ? 'Alles, was an diesem Tag offen war, mit dem Anspruch dieses Jahres.' : 'z. B. -2,5 bei Auszahlung'}>
                  <input id="va-days" className="input" inputMode={kind === 'start' ? 'decimal' : undefined} value={v.days} onChange={(e) => setV({ ...v, days: e.target.value })} required />
                </Field>
                <Field label={kind === 'start' ? 'Notiz (optional)' : 'Grund'} htmlFor="va-note" hint={`Sichtbar für Führungskraft und Admins, für ${name} in der Datenauskunft.`}>
                  <input id="va-note" className="input" maxLength={200} value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} required={kind === 'correction'} />
                </Field>
              </div>
              <button className="btn-primary" disabled={busy}>
                {busy ? <Spinner /> : 'Eintragen'}
              </button>
            </form>
          )}
          {msg && (
            <p role={msg.ok ? 'status' : 'alert'} data-testid="vacation-message" className={`text-sm mt-3 ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>
              {msg.text}
            </p>
          )}
        </Card>
      )}
    </div>
  );
}
