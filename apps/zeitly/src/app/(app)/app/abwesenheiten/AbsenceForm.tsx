'use client';
import { useEffect, useState, type FormEvent, type SyntheticEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { sendCorrection } from '@/components/CorrectionList';
import { Field, Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { parseHours } from '@/domain/hours';
import { savedText, type Saved } from '@/lib/absence-text';
import { ABSENCE_LABELS, fmtDate, fmtDays, fmtMonth, fmtRange, timeOffParts } from '@/lib/format';
import type { TimeOffAccount } from '@/lib/time-off';

/** On a phone a question below the button would lie under the edge. */
const intoView = (el: HTMLElement | null) => el?.scrollIntoView({ block: 'center' });

const WEEK = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];

/** What the days in the form cost, asked for once somebody has chosen them. */
function useCost(q: { type: string; from: string; to: string; half: boolean; userId?: string } | null): { days: number; left: number | null; problem?: string } | null {
  const [cost, setCost] = useState<{ of: string; days: number; left: number | null; problem?: string } | null>(null);
  const of = q && q.from && q.to >= q.from ? new URLSearchParams({ type: q.type, from: q.from, to: q.to, ...(q.half ? { half: '1' } : {}), ...(q.userId ? { userId: q.userId } : {}) }).toString() : '';
  useEffect(() => {
    if (!of) return;
    const stop = new AbortController();
    const wait = setTimeout(async () => {
      const res = await fetch(`/api/absences/preview?${of}`, { signal: stop.signal }).catch(() => null);
      const d = res?.ok ? await res.json().catch(() => null) : null;
      if (d) setCost({ of, ...d });
    }, 300);
    return () => {
      clearTimeout(wait);
      stop.abort();
    };
  }, [of]);
  return cost && cost.of === of ? cost : null;
}

export function AbsenceForm({ today, from, to, userId, timeOff, gaps = [], onDone }: { today: string; /** Days in a row without times, in the month on the page; for managers. */ gaps?: Array<{ from: string; to: string }>; from?: string; to?: string; userId?: string; timeOff?: TimeOffAccount | null; onDone?: () => void }) {
  const t = useT();
  const router = useRouter();
  const [v, setV] = useState({ dateFrom: from ?? today, dateTo: to ?? from ?? today, type: 'vacation', halfDay: false, hours: '', note: '' });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; replace?: Saved['replace'] } | null>(null);
  const [closed, setClosed] = useState(false);
  const [reason, setReason] = useState('');
  /** The last day follows the first until somebody chooses it. */
  const [own, setOwn] = useState(!!to && to !== from);
  /** Days of the absence that have times already. */
  const [times, setTimes] = useState<string[]>([]);
  /** Some hours of one day: a doctor, rain. Vacation and sick leave are days. */
  const inHours = v.dateFrom === v.dateTo && v.type !== 'vacation' && v.type !== 'sick';
  const hours = inHours ? v.hours.trim() : '';
  const halfDay = v.halfDay && v.dateFrom === v.dateTo && !hours;
  /** Somebody has chosen something that is not sent yet. */
  const [touched, setTouched] = useState(!!from);
  /** Every week on these days only, 1 is Monday; for managers. */
  const [weekdays, setWeekdays] = useState<number[]>([]);
  const mayRepeat = !!userId && v.dateFrom !== v.dateTo && v.type !== 'sick';
  const weekly = mayRepeat && weekdays.length > 0;
  const cost = useCost(touched && !hours && !weekly && !closed && v.type !== 'sick' ? { type: v.type, from: v.dateFrom, to: v.dateTo, half: halfDay, userId } : null);
  const change = (x: Partial<typeof v>) => {
    setV({ ...v, ...x });
    setTouched(true);
    setClosed(false);
    setTimes([]);
    setMsg(null);
  };
  const list = (months: Array<{ year: number; month: number }>) => months.map((m) => fmtMonth(m.year, m.month, t)).join(', ');
  const values = () => ({ dateFrom: v.dateFrom, dateTo: v.dateTo, type: v.type, halfDay, minutes: hours ? parseHours(hours) : null, note: v.note || null });
  async function submit(e: SyntheticEvent, timesSeen = false) {
    e.preventDefault();
    if (hours && !((parseHours(hours) ?? 0) > 0 && parseHours(hours)! <= 1440)) return setMsg({ ok: false, text: t('Bitte die Stunden so angeben: 2 oder 1:30.') });
    setBusy(true);
    setMsg(null);
    setTimes([]);
    if (closed) {
      const failed = await sendCorrection({ action: 'absence_create', absence: values(), reason, ...(userId ? { userId } : {}) });
      setBusy(false);
      if (failed) return setMsg({ ok: false, text: t.msg(failed) });
      setMsg({ ok: true, text: t('Korrektur beantragt. Sie gilt, sobald sie übernommen wurde.') });
      setClosed(false);
      setReason('');
      return router.refresh();
    }
    const res = await fetch('/api/absences', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...values(), ...(timesSeen ? { timesSeen } : {}), ...(weekly ? { weekdays } : {}), ...(userId ? { userId } : {}) }) }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok && Array.isArray(d?.details?.times)) return setTimes(d.details.times);
    if (!res?.ok) {
      const months: Array<{ year: number; month: number }> | undefined = res?.status === 409 ? d.details?.months : undefined;
      // a correction is one span of days, so days of every week start after the closed month instead
      if (months && weekly) return setMsg({ ok: false, text: `${list(months)} ${months.length > 1 ? 'sind' : 'ist'} schon abgeschlossen. Bitte „Von“ auf einen späteren Tag setzen.` });
      setClosed(!!months);
      return setMsg({ ok: false, text: months ? (months.length > 1 ? t('{months} sind schon abgeschlossen. Die Abwesenheit braucht deshalb einen Korrekturantrag.', { months: list(months) }) : t('{month} ist schon abgeschlossen. Die Abwesenheit braucht deshalb einen Korrekturantrag.', { month: list(months) })) : t.msg(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')) });
    }
    setMsg({ ok: true, text: `${savedText(d, t)}${d.skipped ? ` ${d.skipped === 1 ? 'Ein Tag ist' : `${d.skipped} Tage sind`} ausgelassen: Feiertag, frei oder schon belegt.` : ''}`, replace: d.replace });
    setTouched(false);
    setWeekdays([]);
    setV({ ...v, halfDay: false, hours: '', note: '' });
    router.refresh();
    onDone?.();
  }
  return (
    <form onSubmit={submit} className="grid sm:grid-cols-2 lg:grid-cols-[repeat(4,minmax(0,1fr))_auto] gap-3 items-end">
      {gaps.length > 0 && (
        <div className="sm:col-span-2 lg:col-span-5 flex flex-wrap items-center gap-2 text-sm" data-testid="absence-gaps">
          <span className="text-muted">Tage ohne Zeiten:</span>
          {gaps.slice(0, 5).map((g) => (
            <button
              key={g.from}
              type="button"
              className={`btn-sm ${v.dateFrom === g.from && v.dateTo === g.to ? 'btn-secondary' : 'btn-ghost border border-line'}`}
              aria-pressed={v.dateFrom === g.from && v.dateTo === g.to}
              onClick={() => {
                setOwn(g.from !== g.to);
                change({ dateFrom: g.from, dateTo: g.to });
              }}
            >
              {fmtRange(g.from, g.to)}
            </button>
          ))}
        </div>
      )}
      <Field label={t('Art')} htmlFor="a-type">
        <select id="a-type" className="input" value={v.type} onChange={(e) => change({ type: e.target.value })}>
          {/* bad weather is for whoever leads the site to decide */}
          {Object.entries(ABSENCE_LABELS).filter(([k]) => k !== 'bad_weather').map(([k, l]) => (
            <option key={k} value={k}>
              {t(l)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('Von')} htmlFor="a-from">
        <input id="a-from" type="date" className="input" value={v.dateFrom} onChange={(e) => change({ dateFrom: e.target.value, dateTo: !own || e.target.value > v.dateTo ? e.target.value : v.dateTo })} required />
      </Field>
      <Field label={t('Bis')} htmlFor="a-to">
        <input id="a-to" type="date" className="input" value={v.dateTo} min={v.dateFrom} onChange={(e) => {
          setOwn(true);
          change({ dateTo: e.target.value });
        }} required />
      </Field>
      <Field label={t('Notiz')} htmlFor="a-note">
        <input id="a-note" className="input" value={v.note} onChange={(e) => setV({ ...v, note: e.target.value })} placeholder={t('optional')} maxLength={500} />
      </Field>
      {inHours && (
        <div className="lg:order-1">
          <Field label={t('Nur Stunden')} htmlFor="a-hours" hint={t('z. B. 1:30 für einen Arzttermin')}>
            <input id="a-hours" className="input" value={v.hours} onChange={(e) => change({ hours: e.target.value })} placeholder={t('optional')} maxLength={10} />
          </Field>
        </div>
      )}
      {mayRepeat && (
        <fieldset className="sm:col-span-2 lg:col-span-5 lg:order-2 flex flex-wrap items-center gap-2 text-sm" data-testid="absence-weekly">
          <legend className="float-left mr-2 text-muted">Jede Woche nur am (optional, z. B. Berufsschule):</legend>
          {WEEK.map((name, i) => (
            <button key={name} type="button" className={`btn btn-sm ${weekdays.includes(i + 1) ? 'btn-secondary' : 'btn-ghost border border-line'}`} aria-pressed={weekdays.includes(i + 1)} onClick={() => {
              change({});
              setWeekdays(weekdays.includes(i + 1) ? weekdays.filter((d) => d !== i + 1) : [...weekdays, i + 1].sort());
            }}>
              {name}
            </button>
          ))}
        </fieldset>
      )}
      <div className="flex items-center gap-3">
        <label className="flex items-center gap-2 text-sm whitespace-nowrap">
          <input type="checkbox" checked={halfDay} disabled={v.dateFrom !== v.dateTo || !!hours} onChange={(e) => change({ halfDay: e.target.checked })} /> {t('½ Tag')}
        </label>
        <button className={closed ? 'hidden' : 'btn-primary flex-1'} disabled={busy || closed}>
          {busy ? <Spinner /> : userId ? t('Eintragen') : v.type === 'sick' ? t('Melden') : t('Beantragen')}
        </button>
      </div>
      {cost && !msg && (
        <p role="status" className={`sm:col-span-2 lg:col-span-5 lg:order-2 text-sm ${cost.problem || (cost.left !== null && cost.left < 0) ? 'text-amber-800' : 'text-muted'}`} data-testid="absence-cost">
          {cost.problem
            ? t.msg(cost.problem)
            : cost.days === 0
            ? t('Diese Tage sind laut Vertrag, Dienstplan oder Feiertag ohnehin frei.')
            : ((what) => (cost.left === null ? `${what}.` : cost.left < 0 ? t('{what}, danach fehlen {days} Urlaub.', { what, days: fmtDays(-cost.left, t) }) : t('{what}, danach bleiben {days} Urlaub.', { what, days: fmtDays(cost.left, t) })))(t('Das macht {days}', { days: fmtDays(cost.days, t) }))}
        </p>
      )}
      {v.type === 'sick' && <p className="sm:col-span-2 lg:col-span-5 lg:order-2 text-xs text-muted">{t('Krankenstand wird nur als Tatsache und Dauer erfasst – bitte keine Diagnose in die Notiz schreiben. Die Krankmeldung an den Arbeitgeber und die ärztliche Bestätigung laufen wie bisher.')}</p>}
      {v.type === 'time_comp' && timeOff && (
        <p className={`sm:col-span-2 lg:col-span-5 lg:order-2 text-sm ${timeOff.left < 0 ? 'text-amber-800' : 'text-muted'}`} data-testid="time-off-account">
          {timeOffParts(timeOff, t)}
        </p>
      )}
      {msg && <p role="status" className={`sm:col-span-2 lg:col-span-5 lg:order-2 text-sm ${msg.ok ? 'text-emerald-700' : 'text-red-700'}`}>{msg.text}</p>}
      {msg?.replace && (
        <p className="sm:col-span-2 lg:col-span-5 lg:order-2 text-sm">
          {msg.replace.count === 1 ? 'Eine Schicht ist' : `${msg.replace.count} Schichten sind`} damit unbesetzt.{' '}
          <Link className="underline font-medium" href={`/admin/dienstplan?w=${msg.replace.monday}&ersatz=${msg.replace.shift}`}>
            Ersatz finden
          </Link>
        </p>
      )}
      {times.length > 0 && (
        <div ref={intoView} role="alert" className="sm:col-span-2 lg:col-span-5 lg:order-2 flex flex-wrap items-center gap-3 rounded-lg bg-amber-50 text-amber-900 p-3 text-sm" data-testid="absence-times">
          <p className="flex-1 min-w-[12rem]">
            {t('Schon Arbeitszeiten eingetragen: {days}. Stimmt das Datum?', { days: `${times.slice(0, 5).map((d) => fmtDate(d, { weekday: true, year: false }, t)).join(' · ')}${times.length > 5 ? ' …' : ''}`.replace(/\.$/, '') })}
          </p>
          <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={(e) => submit(e, true)}>
            {busy ? <Spinner /> : t('Trotzdem eintragen')}
          </button>
        </div>
      )}
      {closed && (
        <div className="sm:col-span-2 lg:col-span-5 lg:order-2 flex flex-wrap items-end gap-3 rounded-lg bg-gray-50 border border-line p-3">
          <div className="flex-1 min-w-[12rem]">
            <Field label={t('Grund der Korrektur')} htmlFor="a-reason">
              <input id="a-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required placeholder={t('z. B. Krankmeldung kam später')} />
            </Field>
          </div>
          <button className="btn-primary" disabled={busy}>
            {busy ? <Spinner /> : t('Als Korrektur beantragen')}
          </button>
        </div>
      )}
    </form>
  );
}

/** Taking out an approved absence that the person may not remove alone. */
export const AskRemoval = whileOpen(AskRemovalNow);
function AskRemovalNow({ id, title }: { id: string; title: string }) {
  const t = useT();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const failed = await sendCorrection({ action: 'absence_delete', targetId: id, reason });
    setBusy(false);
    setErr(failed && t.msg(failed));
    if (failed) return;
    setOpen(false);
    router.refresh();
  }
  return (
    <>
      <button className="btn-ghost btn-sm" onClick={() => setOpen(true)}>
        {t('Stornieren')}
      </button>
      {open && (
        <div className="fixed inset-0 z-40 flex items-end sm:items-center justify-center bg-black/40 p-0 sm:p-4" role="dialog" aria-modal="true" aria-label={t('Stornierung beantragen')}>
          <form onSubmit={submit} className="card w-full sm:max-w-md p-5 rounded-b-none sm:rounded-b-[var(--radius)] max-h-[92dvh] overflow-auto space-y-3 text-sm">
            <h2 className="font-semibold text-lg">{t('Stornierung beantragen')}</h2>
            <p>{title}</p>
            <Field label={t('Grund')} htmlFor="ar-reason">
              <input id="ar-reason" className="input" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} required autoFocus />
            </Field>
            <p className="text-muted">{t('Bis zur Entscheidung bleibt die Abwesenheit eingetragen.')}</p>
            {err && <p className="text-red-700">{err}</p>}
            <div className="flex gap-2 pt-1">
              <button className="btn-primary flex-1" disabled={busy}>
                {busy ? <Spinner /> : t('Beantragen')}
              </button>
              <button type="button" className="btn-ghost" onClick={() => setOpen(false)} disabled={busy}>
                {t('Abbrechen')}
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

export const AbsenceRowActions = whileOpen(AbsenceRowActionsNow);
function AbsenceRowActionsNow({ id, requested, series }: { id: string; requested: boolean; /** One of a day off every week. */ series?: boolean }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function remove(question: string, more = '') {
    if (!confirm(question)) return;
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/absences/${id}${more}`, { method: 'DELETE' }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr(t.msg((await res?.json().catch(() => null))?.error || tk('Keine Verbindung.')));
    router.refresh();
  }
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      {err && <span className="text-xs text-red-700">{err}</span>}
      <button className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => remove(requested ? t('Antrag zurückziehen?') : t('Abwesenheit entfernen? Die Tage zählen dann wieder als normale Arbeitstage.'))}>
        {requested ? t('Zurückziehen') : t('Entfernen')}
      </button>
      {series && (
        <button className="btn-ghost btn-sm text-red-700" disabled={busy} onClick={() => remove('Diesen und alle späteren Tage dieser Serie entfernen? Sie zählen dann wieder als normale Arbeitstage.', '?series=1')}>
          Ab hier alle
        </button>
      )}
    </span>
  );
}
