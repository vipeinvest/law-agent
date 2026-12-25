'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { Badge, Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { savedText } from '@/lib/absence-text';
import { ABSENCE_LABELS, fmtDate, fmtDays, timeOffParts } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { LeaveAct, LeaveView } from '@/lib/tablet-leave';
import { Back, type Person } from './parts';

export type LeaveAnswer = LeaveView | { error: string; status: number } | 'offline';

/** A second tap must not confirm what appears in the same place. */
const SURE_LOCK_MS = 1_200;
const UNSURE = tk('Keine Verbindung. Ob es angekommen ist, ist nicht sicher. Bitte gleich nochmals versuchen, doppelt gesendet wird nichts.');

/** Days off at the shared tablet: what is left, a request, and what became of earlier ones. */
export function Leave({ person, view, ask, onView, onBusy, onBack, onPin }: { person: Person; view: LeaveView; ask: (act?: LeaveAct) => Promise<LeaveAnswer>; onView: (v: LeaveView) => void; onBusy: (b: boolean) => void; onBack: () => void; onPin: (error: string) => void }) {
  const t = useT();
  const [v, setV] = useState<{ type: 'vacation' | 'time_comp'; dateFrom: string; dateTo: string; halfDay: boolean }>({ type: 'vacation', dateFrom: '', dateTo: '', halfDay: false });
  const [sending, setSending] = useState<'ask' | 'withdraw' | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sure, setSure] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!sure) return;
    const timer = window.setTimeout(() => setReady(true), SURE_LOCK_MS);
    return () => window.clearTimeout(timer);
  }, [sure]);
  /** A request without an answer: sent again it has the same id, so it counts once. */
  const unsure = useRef<{ what: string; clientId: string } | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  const oneDay = !!v.dateFrom && v.dateFrom === v.dateTo;
  const year = view.years.find((y) => y.year === Number((v.dateFrom || view.today).slice(0, 4)));

  async function send(act: LeaveAct, done: (a: LeaveView) => string) {
    setSending('ask' in act ? 'ask' : 'withdraw');
    setMsg(null);
    onBusy(true);
    const a = await ask(act);
    if (gone.current) return;
    // it may have been decided about meanwhile: show how it is now
    const fresh = a !== 'offline' && 'error' in a && a.status === 409 ? await ask() : null;
    if (gone.current) return;
    setSending(null);
    setSure(null);
    onBusy(false);
    if (a === 'offline') return setMsg({ ok: false, text: t(UNSURE) });
    unsure.current = null;
    if ('error' in a) {
      if (a.status === 401) return window.location.reload();
      if (a.status === 403 || a.status === 429 || a.status === 404) return onPin(a.error);
      if (fresh && fresh !== 'offline' && !('error' in fresh)) onView(fresh);
      return setMsg({ ok: false, text: t.msg(a.error) });
    }
    onView(a);
    setMsg({ ok: true, text: done(a) });
    if ('ask' in act) setV({ ...v, dateFrom: '', dateTo: '', halfDay: false });
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    setSure(null);
    const days = { ...v, halfDay: oneDay && v.halfDay };
    const what = JSON.stringify(days);
    if (unsure.current?.what !== what) unsure.current = { what, clientId: newId() };
    send({ ask: { ...days, clientId: unsure.current.clientId } }, (a) => (a.saved ? savedText(a.saved, t) : `${t('Antrag gesendet')}.`));
  }
  const range = (i: { from: string; to: string }) => (i.from === i.to ? fmtDate(i.from, { weekday: true }, t) : `${fmtDate(i.from, { weekday: true }, t)} – ${fmtDate(i.to, { weekday: true }, t)}`);

  return (
    <div className="max-w-2xl mx-auto" data-testid="tablet-leave">
      <Back onClick={onBack} disabled={!!sending}>
        {t('Zur Stempeluhr')}
      </Back>
      <p className="text-xl text-muted [overflow-wrap:anywhere]">{person.name}</p>
      <h1 className="text-3xl font-bold tracking-tight">{t('Urlaub und Zeitausgleich')}</h1>

      <form onSubmit={submit} className="mt-5 grid gap-4 grid-cols-2">
        {view.timeOff && (
          <div className="col-span-2 grid grid-cols-2 gap-3" role="group" aria-label={t('Art')}>
            {(['vacation', 'time_comp'] as const).map((type) => (
              <button key={type} type="button" className={clsx('btn !min-h-[60px] text-lg', v.type === type ? 'bg-brand text-brand-fg' : 'bg-card border border-line')} aria-pressed={v.type === type} onClick={() => setV({ ...v, type })} disabled={!!sending}>
                {t(ABSENCE_LABELS[type])}
              </button>
            ))}
          </div>
        )}
        <p className="col-span-2 text-lg" data-testid="tablet-left">
          {v.type === 'time_comp' && view.timeOff ? timeOffParts(view.timeOff, t) : year && <>{t('Urlaub offen')} {year.year}: <strong>{fmtDays(year.left, t)}</strong></>}
        </p>
        <div className="col-span-2 min-[480px]:col-span-1">
          <label className="label" htmlFor="l-from">
            {t('Von')}
          </label>
          <input id="l-from" type="date" className="input !min-h-[60px] text-xl" min={view.today} value={v.dateFrom} onChange={(e) => setV({ ...v, dateFrom: e.target.value, dateTo: !v.dateTo || e.target.value > v.dateTo ? e.target.value : v.dateTo })} required disabled={!!sending} />
        </div>
        <div className="col-span-2 min-[480px]:col-span-1">
          <label className="label" htmlFor="l-to">
            {t('Bis')}
          </label>
          <input id="l-to" type="date" className="input !min-h-[60px] text-xl" min={v.dateFrom || view.today} value={v.dateTo} onChange={(e) => setV({ ...v, dateTo: e.target.value })} required disabled={!!sending} />
        </div>
        {oneDay && (
          <label className="col-span-2 flex items-center gap-3 min-h-[48px] text-lg">
            <input type="checkbox" className="w-6 h-6" checked={v.halfDay} onChange={(e) => setV({ ...v, halfDay: e.target.checked })} disabled={!!sending} /> {t('Nur ein halber Tag')}
          </label>
        )}
        <button className="btn-primary col-span-2 !min-h-[72px] text-2xl" disabled={!!sending}>
          {sending === 'ask' ? <Spinner /> : t('Beantragen')}
        </button>
      </form>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={clsx('mt-4 text-lg rounded-lg px-4 py-3', msg.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-800')}>
          {msg.text}
        </p>
      )}

      {view.items.length > 0 && (
        <section className="mt-8">
          <h2 className="font-semibold mb-1">{t('Eingetragen und beantragt')}</h2>
          <ul className="divide-y divide-line">
            {view.items.map((i) => (
              <li key={i.id} className="py-3 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="tablet-leave-item">
                <div className="min-w-0 flex-1 basis-48">
                  <div className="text-lg">{range(i)}</div>
                  <div className="text-muted">
                    {t(ABSENCE_LABELS[i.type])}
                    {i.halfDay && ` (${t('halber Tag')})`}
                  </div>
                  {i.reason && <div className="text-red-700 [overflow-wrap:anywhere]">{t('Grund: {reason}', { reason: i.reason })}</div>}
                </div>
                <Badge tone={i.status === 'approved' ? 'green' : i.status === 'rejected' ? 'red' : 'amber'}>{i.status === 'approved' ? t('Genehmigt') : i.status === 'rejected' ? t('Abgelehnt') : t('Beantragt')}</Badge>
                {i.status === 'requested' && (
                  <button type="button" className={clsx('!min-h-[52px]', sure === i.id ? 'btn-danger' : 'btn-secondary')} disabled={!!sending || (sure === i.id && !ready)} onClick={() => (sure === i.id ? send({ withdraw: i.id }, () => t('Antrag zurückgezogen.')) : setSure(i.id))}>
                    {sending === 'withdraw' && sure === i.id ? <Spinner /> : sure === i.id ? t('Antrag zurückziehen?') : t('Zurückziehen')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
