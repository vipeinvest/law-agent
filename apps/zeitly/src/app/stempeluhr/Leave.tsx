'use client';
import { useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { Badge, Spinner } from '@/components/ui';
import { parseHours } from '@/domain/hours';
import { useT } from '@/i18n/client';
import { savedText } from '@/lib/absence-text';
import { ABSENCE_LABELS, fmtDate, fmtDays, partOfDay, timeOffParts } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { LeaveAct, LeaveView } from '@/lib/tablet-leave';
import { Back, MessageBox, useSend, Withdraw, type PageProps } from './parts';

/** Days off at the shared tablet: what is left, a request, and what became of earlier ones. */
export function Leave(props: PageProps<LeaveView, LeaveAct>) {
  const { person, view, onBack } = props;
  const t = useT();
  const { sending, msg, sure, setSure, send } = useSend(props);
  const [v, setV] = useState<{ type: 'vacation' | 'time_comp'; dateFrom: string; dateTo: string; halfDay: boolean; hours: string }>({ type: 'vacation', dateFrom: '', dateTo: '', halfDay: false, hours: '' });
  const [wrong, setWrong] = useState(false);
  /** A request without an answer: sent again it has the same id, so it counts once. */
  const unsure = useRef<{ what: string; clientId: string } | null>(null);
  const oneDay = !!v.dateFrom && v.dateFrom === v.dateTo;
  /** Vacation is days, time off can be an hour. */
  const hours = oneDay && v.type === 'time_comp' ? v.hours.trim() : '';
  const year = view.years.find((y) => y.year === Number((v.dateFrom || view.today).slice(0, 4)));

  async function withdraw(id: string) {
    // with a definite answer the list is fresh, so whatever was unsure before can be seen there
    if ((await send(id, { withdraw: id }, () => t('Antrag zurückgezogen.'))) !== 'unsure') unsure.current = null;
  }
  async function submit(e: FormEvent) {
    e.preventDefault();
    const minutes = hours ? parseHours(hours) : null;
    const unreadable = !!hours && !(minutes! > 0 && minutes! <= 1440);
    setWrong(unreadable);
    if (unreadable) return;
    const days = { type: v.type, dateFrom: v.dateFrom, dateTo: v.dateTo, halfDay: oneDay && v.halfDay && !hours, minutes };
    const what = JSON.stringify(days);
    if (unsure.current?.what !== what) unsure.current = { what, clientId: newId() };
    const result = await send('ask', { ask: { ...days, clientId: unsure.current.clientId } }, (a) => (a.saved ? savedText(a.saved, t) : `${t('Antrag gesendet')}.`));
    if (result !== 'unsure') unsure.current = null;
    if (result === 'done') setV({ ...v, dateFrom: '', dateTo: '', halfDay: false, hours: '' });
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
          {v.type === 'time_comp' && view.timeOff ? timeOffParts(view.timeOff, t) : year && <>{t('Urlaub offen')} {year.year}: <strong>{year.left === null ? t('Stand noch nicht eingetragen') : fmtDays(year.left, t)}</strong></>}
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
            <input type="checkbox" className="w-6 h-6" checked={v.halfDay && !hours} onChange={(e) => setV({ ...v, halfDay: e.target.checked })} disabled={!!sending || !!hours} /> {t('Nur ein halber Tag')}
          </label>
        )}
        {oneDay && v.type === 'time_comp' && (
          <div className="col-span-2">
            <label className="label" htmlFor="l-hours">
              {t('Nur Stunden')}
            </label>
            <input id="l-hours" className="input !min-h-[60px] text-xl" value={v.hours} onChange={(e) => setV({ ...v, hours: e.target.value })} placeholder="1:30" maxLength={10} autoComplete="off" disabled={!!sending} aria-invalid={wrong} aria-describedby={wrong ? 'l-hours-wrong' : undefined} />
            {wrong && (
              <p id="l-hours-wrong" role="alert" className="mt-1 text-red-700">
                {t('Bitte die Stunden so angeben: 2 oder 1:30.')}
              </p>
            )}
          </div>
        )}
        <button className="btn-primary col-span-2 !min-h-[72px] text-2xl" disabled={!!sending}>
          {sending === 'ask' ? <Spinner /> : t('Beantragen')}
        </button>
      </form>
      <MessageBox msg={msg} />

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
                    {partOfDay(i, t)}
                  </div>
                  {i.reason && <div className="text-red-700 [overflow-wrap:anywhere]">{t('Grund: {reason}', { reason: i.reason })}</div>}
                </div>
                <Badge tone={i.status === 'approved' ? 'green' : i.status === 'rejected' ? 'red' : 'amber'}>{i.status === 'approved' ? t('Genehmigt') : i.status === 'rejected' ? t('Abgelehnt') : t('Beantragt')}</Badge>
                {i.status === 'requested' && <Withdraw busy={sending === i.id} disabled={!!sending} sure={sure === i.id} onAsk={() => setSure(i.id)} onSure={() => withdraw(i.id)} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
