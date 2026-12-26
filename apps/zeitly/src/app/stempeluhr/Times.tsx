'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import { ChevronLeft, ChevronRight, Pencil, Plus } from 'lucide-react';
import { Badge, Spinner } from '@/components/ui';
import { addDays, formatMinutes } from '@/domain/time';
import { useT } from '@/i18n/client';
import { fmtDate } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import { REASONS, REASONS_FOR, type Reason } from '@/lib/tablet-reasons';
import type { TimesAct, TimesView } from '@/lib/tablet-times';
import { Back, MessageBox, useSend, Withdraw, type PageProps } from './parts';

type Mode = 'add' | 'change' | 'remove';
interface Draft {
  mode: Mode;
  /** The booking it is about, null for a missing one. */
  id: string | null;
  start: string;
  end: string;
  breakMinutes: string;
  reason: Reason | null;
  text: string;
}
const TIME = /^\d{2}:\d{2}$/;

/** Wrong or missing times at the shared tablet: pick the day and the booking, say how it was, and somebody decides. */
export function Times(props: PageProps<TimesView, TimesAct>) {
  const { person, view, onBack } = props;
  const t = useT();
  const { sending, msg, setMsg, sure, setSure, send } = useSend(props);
  const [date, setDate] = useState(view.today);
  const [draft, setDraft] = useState<Draft | null>(null);
  /** Something without an answer: sent again it has the same id, so it counts once. */
  const unsure = useRef<{ what: string; clientId: string } | null>(null);
  const form = useRef<HTMLFormElement>(null);
  const open = draft && (draft.id ?? 'new');
  useEffect(() => {
    if (open) form.current?.scrollIntoView({ block: 'nearest' });
  }, [open]);
  const entries = view.entries.filter((e) => e.date === date);
  const booked = (e: TimesView['entries'][number]) => `${e.start ? `${e.start} – ${e.end ?? '…'}` : `${formatMinutes(e.minutes)} h`}${e.breakMinutes ? `, ${t('{n} min Pause', { n: e.breakMinutes })}` : ''}`;

  function go(to: string) {
    if (to < view.first || to > view.today) return;
    setDate(to);
    setDraft(null);
    setMsg(null);
  }
  function pick(e: TimesView['entries'][number] | null) {
    setMsg(null);
    setDraft({ mode: e ? 'change' : 'add', id: e?.id ?? null, start: e?.start ?? '', end: e?.end ?? '', breakMinutes: String(e?.breakMinutes ?? 0), reason: null, text: '' });
  }
  async function withdraw(id: string) {
    // with a definite answer the list is fresh, so whatever was unsure before can be seen there
    if ((await send(id, { withdraw: id }, () => t('Antrag zurückgezogen.'))) !== 'unsure') unsure.current = null;
  }
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    if (!draft) return;
    setSure(null);
    const { mode, id, start, end, reason, text } = draft;
    const pause = Number(draft.breakMinutes || 0);
    const no = (what: string) => setMsg({ ok: false, text: what });
    if (mode !== 'remove') {
      if (!TIME.test(start) || !TIME.test(end)) return no(t('Bitte Beginn und Ende angeben.'));
      if (!Number.isInteger(pause) || pause < 0 || pause > 600) return no(t('Bitte die Pause in Minuten angeben.'));
      const was = view.entries.find((e) => e.id === id);
      if (was && was.start === start && was.end === end && was.breakMinutes === pause) return no(t.msg('Bitte zuerst etwas ändern.'));
    }
    if (!reason) return no(t('Bitte einen Grund antippen.'));
    if (reason === 'other' && !text.trim()) return no(t.msg('Bitte schreib kurz dazu, was nicht stimmt.'));
    const what = JSON.stringify([date, draft]);
    if (unsure.current?.what !== what) unsure.current = { what, clientId: newId() };
    const why = { reason, text: reason === 'other' ? text.trim() : undefined, clientId: unsure.current.clientId };
    const times = { start, end, breakMinutes: pause };
    const act: TimesAct = !id ? { add: { date, ...times, ...why } } : mode === 'remove' ? { remove: { id, ...why } } : { change: { id, ...times, ...why } };
    const result = await send('ask', act, () => t('Gesendet. Deine Führungskraft entscheidet, bis dahin bleibt alles, wie es ist.'));
    if (result !== 'unsure') unsure.current = null;
    if (result === 'done') setDraft(null);
  }
  const choice = (on: boolean) => clsx('btn !min-h-[56px] text-lg', on ? 'bg-brand text-brand-fg' : 'bg-card border border-line');
  const field = 'input !min-h-[60px] text-2xl tabular-nums';

  return (
    <div className="max-w-2xl mx-auto" data-testid="tablet-times">
      <Back onClick={onBack} disabled={!!sending}>
        {t('Zur Stempeluhr')}
      </Back>
      <p className="text-xl text-muted [overflow-wrap:anywhere]">{person.name}</p>
      <h1 className="text-3xl font-bold tracking-tight">{t('Zeit stimmt nicht')}</h1>

      <div className="mt-5 flex items-end gap-2">
        <button type="button" className="btn-secondary !min-h-[60px] !px-4" aria-label={t('Tag davor')} onClick={() => go(addDays(date, -1))} disabled={!!sending || date <= view.first}>
          <ChevronLeft className="w-6 h-6" />
        </button>
        <div className="flex-1 min-w-0">
          <label className="label" htmlFor="w-date">
            {t('An welchem Tag?')}
          </label>
          <input id="w-date" type="date" className="input !min-h-[60px] text-xl" min={view.first} max={view.today} value={date} onChange={(e) => go(e.target.value)} disabled={!!sending} />
        </div>
        <button type="button" className="btn-secondary !min-h-[60px] !px-4" aria-label={t('Tag danach')} onClick={() => go(addDays(date, 1))} disabled={!!sending || date >= view.today}>
          <ChevronRight className="w-6 h-6" />
        </button>
      </div>

      <h2 className="font-semibold mt-6 mb-2">{fmtDate(date, { weekday: true }, t)}</h2>
      <div className="grid gap-3">
        {entries.map((e) =>
          e.asked ? (
            <p key={e.id} className="rounded-lg border border-line px-4 py-3 text-lg flex flex-wrap items-center justify-between gap-2 tabular-nums">
              {booked(e)} <Badge tone="amber">{t('Beantragt')}</Badge>
            </p>
          ) : (
            <button key={e.id} type="button" className={clsx(choice(draft?.id === e.id), '!justify-between tabular-nums text-left')} aria-pressed={draft?.id === e.id} onClick={() => pick(e)} disabled={!!sending}>
              {booked(e)} <Pencil className="w-5 h-5 shrink-0" aria-hidden />
            </button>
          ),
        )}
        <button type="button" className={clsx(choice(draft?.mode === 'add'), '!justify-between text-left')} aria-pressed={draft?.mode === 'add'} onClick={() => pick(null)} disabled={!!sending}>
          {t('Eine Zeit fehlt')} <Plus className="w-5 h-5 shrink-0" aria-hidden />
        </button>
      </div>

      {draft && (
        <form ref={form} onSubmit={submit} noValidate className="mt-6 grid gap-4 grid-cols-2 scroll-mt-4 scroll-mb-4">
          {draft.id && (
            <div className="col-span-2 grid min-[480px]:grid-cols-2 gap-3" role="group" aria-label={t('Was soll geschehen?')}>
              {(['change', 'remove'] as const).map((mode) => (
                <button key={mode} type="button" className={choice(draft.mode === mode)} aria-pressed={draft.mode === mode} onClick={() => setDraft({ ...draft, mode, reason: null })} disabled={!!sending}>
                  {mode === 'change' ? t('Zeiten ändern') : t('Buchung löschen')}
                </button>
              ))}
            </div>
          )}
          {draft.mode !== 'remove' && (
            <>
              <div>
                <label className="label" htmlFor="w-start">
                  {t('Beginn')}
                </label>
                <input id="w-start" type="time" className={field} value={draft.start} onChange={(e) => setDraft({ ...draft, start: e.target.value })} disabled={!!sending} />
              </div>
              <div>
                <label className="label" htmlFor="w-end">
                  {t('Ende')}
                </label>
                <input id="w-end" type="time" className={field} value={draft.end} onChange={(e) => setDraft({ ...draft, end: e.target.value })} disabled={!!sending} />
              </div>
              <div className="col-span-2 min-[480px]:col-span-1">
                <label className="label" htmlFor="w-break">
                  {t('Pause (min)')}
                </label>
                <input id="w-break" type="text" inputMode="numeric" className={field} value={draft.breakMinutes} onChange={(e) => setDraft({ ...draft, breakMinutes: e.target.value.replace(/\D/g, '').slice(0, 3) })} onFocus={(e) => e.target.select()} disabled={!!sending} />
              </div>
            </>
          )}
          <fieldset className="col-span-2">
            <legend className="label">{t('Grund')}</legend>
            <div className="flex flex-wrap gap-3">
              {REASONS_FOR[draft.mode].map((r) => (
                <button key={r} type="button" className={choice(draft.reason === r)} aria-pressed={draft.reason === r} onClick={() => setDraft({ ...draft, reason: r })} disabled={!!sending}>
                  {t(REASONS[r])}
                </button>
              ))}
            </div>
          </fieldset>
          {draft.reason === 'other' && (
            <div className="col-span-2">
              <label className="label" htmlFor="w-text">
                {t('Was stimmt nicht?')}
              </label>
              <input id="w-text" className="input !min-h-[60px] text-xl" maxLength={300} value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} disabled={!!sending} />
            </div>
          )}
          <button className="btn-primary col-span-2 !min-h-[72px] text-2xl" disabled={!!sending}>
            {sending === 'ask' ? <Spinner /> : t('An die Führungskraft senden')}
          </button>
        </form>
      )}
      <MessageBox msg={msg} />

      {view.items.length > 0 && (
        <section className="mt-8">
          <h2 className="font-semibold mb-1">{t('Gemeldet')}</h2>
          <ul className="divide-y divide-line">
            {view.items.map((i) => (
              <li key={i.id} className="py-3 flex flex-wrap items-center gap-x-4 gap-y-2" data-testid="tablet-times-item">
                <div className="min-w-0 flex-1 basis-48">
                  <div className="text-lg [overflow-wrap:anywhere]">{i.text}</div>
                  {i.answer && <div className="text-red-700 [overflow-wrap:anywhere]">{t('Grund: {reason}', { reason: i.answer })}</div>}
                </div>
                <Badge tone={i.status === 'applied' ? 'green' : i.status === 'rejected' ? 'red' : 'amber'}>{i.status === 'applied' ? t('Übernommen') : i.status === 'rejected' ? t('Abgelehnt') : t('Beantragt')}</Badge>
                {i.status === 'open' && <Withdraw busy={sending === i.id} disabled={!!sending} sure={sure === i.id} onAsk={() => setSure(i.id)} onSure={() => withdraw(i.id)} />}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
