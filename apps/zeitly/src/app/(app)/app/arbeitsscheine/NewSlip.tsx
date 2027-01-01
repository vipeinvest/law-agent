'use client';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ChevronRight, Plus, Share2, X } from 'lucide-react';
import { DurationInput, durationToBook } from '@/components/HourInputs';
import { ProjectSelect } from '@/components/ProjectSelect';
import { Field, Spinner } from '@/components/ui';
import { useAfterTrial } from '@/components/after-trial';
import { addDays, formatMinutes, toISODate } from '@/domain/time';
import { materialOf, SLIP_DAYS, slipsToWrite, totalOf, type BookedJob, type SlipInput, type SlipLine, type Stroke } from '@/domain/work-slip';
import { useT } from '@/i18n/client';
import { fmtDate } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import { dropSlip, keepSlip, sendSlip, SLIPS_CHANGED, waitingSlips, type SentSlip } from '@/lib/slip-queue';
import { refreshPage } from '@/lib/stored-page';
import { SignaturePad } from './SignaturePad';

export interface SlipProject { id: string; code: string; name: string; customer: string | null; billable: boolean }

interface Form {
  date: string;
  projectId: string | null;
  customer: string;
  done: string;
  material: string;
  work: string;
  travel: string;
  others: Array<{ label: string; time: string }>;
}
/** The customer reads and signs in German, whatever language the app is set to. */
const CUSTOMER = { total: 'Zusammen', work: 'Arbeit', travel: 'Fahrt', agree: 'Ich bestätige die oben angeführten Arbeiten und Stunden.', name: 'Name in Blockschrift', sign: 'Hier unterschreiben', again: 'Noch einmal', save: 'Unterschreiben' };
/** Ends with the tab. */
const DRAFT = 'fairhours:slip-draft';
interface Draft { userId: string; day: string; form: Form }
function draft(userId: string): Draft | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT) ?? 'null') as Draft | null;
    return d?.userId === userId ? d : null;
  } catch {
    return null;
  }
}
function keepDraft(userId: string, d: Omit<Draft, 'userId'> | null): void {
  try {
    if (d) sessionStorage.setItem(DRAFT, JSON.stringify({ userId, ...d }));
    else sessionStorage.removeItem(DRAFT);
  } catch {
    /* blocked: then it is only on the page */
  }
}
const time = (minutes: number) => (minutes ? formatMinutes(minutes) : '');

/** Filled in by whoever did the work, then handed to the customer to sign. */
export function NewSlip({ userId, asked, timeZone, projects, jobs, first }: { userId: string; /** The day this page was made: without a connection it may be an older one. */ asked: string; timeZone: string; projects: SlipProject[]; jobs: BookedJob[]; /** What the clock is running for. */ first: string | null }) {
  const t = useT();
  const router = useRouter();
  const over = useAfterTrial();
  const [today, setToday] = useState(asked);
  const [form, setForm] = useState<Form | null>(null);
  const [ready, setReady] = useState<Omit<SlipInput, 'signature'> | null>(null);
  const [name, setName] = useState('');
  const [strokes, setStrokes] = useState<Stroke[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<SentSlip | 'waiting' | null>(null);
  const [waiting, setWaiting] = useState<Array<{ date: string; projectId: string | null }>>([]);
  const top = useRef<HTMLDivElement>(null);
  const step = ready ? 'sign' : form ? 'form' : 'start';
  // on a phone the next step begins at the top, not where the button was
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current !== step) top.current?.scrollIntoView({ block: 'start' });
    shown.current = step;
  }, [step]);

  // a phone may load the page anew while somebody makes a call: what was typed is still there, for that day
  useEffect(() => {
    const d = draft(userId);
    if (d?.day !== toISODate(new Date(), timeZone)) return;
    setToday((was) => (d.day > was ? d.day : was));
    setForm((f) => f ?? d.form);
  }, [userId, timeZone]);
  useEffect(() => {
    if (form) keepDraft(userId, { day: toISODate(new Date(), timeZone), form });
  }, [form, userId, timeZone]);
  // nothing waits any more: it says so itself by standing in the list
  useEffect(() => {
    const look = () => {
      const left = waitingSlips(userId);
      setWaiting(left.map((w) => w.slip));
      setSaved((was) => (was === 'waiting' && !left.length ? null : was));
    };
    look();
    window.addEventListener(SLIPS_CHANGED, look);
    return () => window.removeEventListener(SLIPS_CHANGED, look);
  }, [userId]);

  /** What was booked for it, and the customer of the project. */
  const about = (date: string, projectId: string | null): Pick<Form, 'customer' | 'done' | 'work' | 'travel'> => {
    const job = jobs.find((j) => j.date === date && j.projectId === projectId);
    return { customer: projects.find((p) => p.id === projectId)?.customer ?? '', done: job?.done ?? '', work: time(job?.work ?? 0), travel: time(job?.travel ?? 0) };
  };
  const bookedOn = (date: string) => (jobs.find((j) => j.date === date && !j.written) ?? jobs.find((j) => j.date === date))?.projectId ?? null;
  function open(job?: BookedJob) {
    const now = toISODate(new Date(), timeZone);
    const latest = now > asked ? now : asked;
    const day = job?.date ?? latest;
    const projectId = job?.projectId ?? ((day === asked && first) || bookedOn(day));
    setToday(latest);
    setSaved(null);
    setError(null);
    setName('');
    setStrokes([]);
    setForm({ date: day, projectId, material: '', others: [], ...about(day, projectId) });
  }
  const set = (p: Partial<Form>) => {
    setError(null);
    setForm((f) => f && { ...f, ...p });
  };
  /** Another job brings its own hours; what was typed stays where nothing is known. */
  function pick(date: string, projectId: string | null) {
    if (!form) return;
    if (!projectId && !form.customer && date !== form.date) projectId = bookedOn(date);
    const [was, is] = [about(form.date, form.projectId), about(date, projectId)];
    const keep = (k: keyof typeof is) => (form[k] && form[k] !== was[k] ? form[k] : is[k]);
    set({ date, projectId, customer: keep('customer'), done: keep('done'), work: keep('work'), travel: keep('travel') });
  }

  function next(e: FormEvent) {
    e.preventDefault();
    if (!form) return;
    if (!form.projectId && !form.customer.trim()) return setError(t('Bitte trag ein, für wen du gearbeitet hast.'));
    const lines: SlipLine[] = [];
    for (const [label, text] of [[CUSTOMER.work, form.work], [CUSTOMER.travel, form.travel], ...form.others.map((o) => [o.label.trim(), o.time] as const)] as const) {
      if (!text.trim() && !(label && ![CUSTOMER.work, CUSTOMER.travel].includes(label))) continue;
      const d = durationToBook(text, t);
      if ('error' in d) return setError(d.error);
      if (!label) return setError(t('Bitte trag ein, von wem die Stunden sind.'));
      if (d.minutes) lines.push({ label, minutes: d.minutes });
    }
    const material = materialOf(form.material);
    if (!form.done.trim() && !material.length && !lines.length) return setError(t('Bitte trag ein, was gemacht wurde.'));
    setError(null);
    setReady({ request: newId(), date: form.date, projectId: form.projectId, customer: form.customer.trim(), done: form.done.trim(), material, lines });
  }
  async function save(signed: boolean) {
    if (!ready || busy) return;
    if (signed && (!strokes.length || !name.trim())) return setError('Bitte den Namen eintragen und im Feld unterschreiben.');
    const slip: SlipInput = { ...ready, signature: signed ? { name: name.trim(), strokes, at: new Date().toISOString() } : null };
    setBusy(true);
    setError(null);
    // on the phone first: a signature is not asked for twice
    const kept = keepSlip(userId, slip);
    const r = await sendSlip(slip);
    setBusy(false);
    if (r && 'error' in r) {
      dropSlip(slip.request);
      return setError(t.msg(r.error));
    }
    if (!r && !kept) return setError(t('Keine Verbindung. Bitte nochmals versuchen.'));
    if (r) dropSlip(slip.request);
    setSaved(r ? r.sent : 'waiting');
    keepDraft(userId, null);
    setReady(null);
    setForm(null);
    if (r) refreshPage(router);
  }
  /** As a file where the phone can pass it on, by mail or messenger; otherwise it is opened. */
  async function share(s: SentSlip) {
    const url = `/api/slips/${s.id}`;
    setBusy(true);
    const blob = await fetch(url).then((r) => (r.ok ? r.blob() : null), () => null);
    setBusy(false);
    const file = blob && new File([blob], `Arbeitsschein_${s.no}.pdf`, { type: 'application/pdf' });
    if (!file || !navigator.canShare?.({ files: [file] })) return void window.open(url, '_blank');
    await navigator.share({ files: [file] }).catch(() => undefined);
  }

  if (over) return null;
  // not for closed projects, nor for work inside the company
  const missing = slipsToWrite(jobs.filter((j) => projects.some((p) => p.id === j.projectId && (p.customer || p.billable))), waiting, today);
  const problem = error && <p role="alert" className="text-sm text-red-700">{error}</p>;

  if (ready) {
    const project = projects.find((p) => p.id === ready.projectId)?.name;
    return (
      <div ref={top} className="card p-4 sm:p-5 space-y-4 scroll-mt-20" data-testid="slip-sign">
        <p className="rounded-lg bg-brand/10 px-3 py-2 text-sm font-medium">{t('Gib das Handy jetzt dem Kunden.')}</p>
        <div lang="de" className="space-y-4">
          <div>
            <h2 className="text-lg font-semibold">Arbeitsschein</h2>
            <p className="text-sm text-muted">{[ready.customer, project, fmtDate(ready.date)].filter(Boolean).join(', ')}</p>
          </div>
          {ready.done && <p className="whitespace-pre-line [overflow-wrap:anywhere]">{ready.done}</p>}
          {ready.material.length > 0 && (
            <div>
              <h3 className="text-sm font-semibold">Material</h3>
              <ul className="list-disc pl-5">{ready.material.map((m, i) => <li key={i} className="[overflow-wrap:anywhere]">{m}</li>)}</ul>
            </div>
          )}
          {ready.lines.length > 0 && (
            <table className="w-full max-w-sm tabular-nums">
              <tbody>
                {ready.lines.map((l, i) => (
                  <tr key={i}>
                    <td className="py-0.5 pr-3 [overflow-wrap:anywhere]">{l.label}</td>
                    <td className="py-0.5 text-right whitespace-nowrap">{formatMinutes(l.minutes)} h</td>
                  </tr>
                ))}
                {ready.lines.length > 1 && (
                  <tr className="font-semibold border-t border-line">
                    <td className="py-1 pr-3">{CUSTOMER.total}</td>
                    <td className="py-1 text-right whitespace-nowrap">{formatMinutes(totalOf(ready.lines))} h</td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
          <p className="text-sm">{CUSTOMER.agree}</p>
          <Field label={CUSTOMER.name} htmlFor="slip-signer">
            <input id="slip-signer" className="input" autoComplete="off" maxLength={120} value={name} onChange={(e) => { setError(null); setName(e.target.value); }} />
          </Field>
          <div>
            <div className="flex items-center justify-between min-h-9">
              <span className="text-sm font-medium">{CUSTOMER.sign}</span>
              {strokes.length > 0 && <button type="button" className="btn-ghost btn-sm" onClick={() => setStrokes([])}>{CUSTOMER.again}</button>}
            </div>
            <SignaturePad label={CUSTOMER.sign} strokes={strokes} onChange={(s) => { setError(null); setStrokes(s); }} />
          </div>
          {problem}
          <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => save(true)}>{busy ? <Spinner /> : CUSTOMER.save}</button>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-line pt-3">
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => { setError(null); setStrokes([]); setReady(null); }}>{t('Zurück')}</button>
          <button type="button" className="btn-ghost btn-sm" disabled={busy} onClick={() => save(false)}>{t('Kunde nicht da: ohne Unterschrift speichern')}</button>
        </div>
      </div>
    );
  }
  if (form) {
    return (
      <div ref={top} className="card p-4 sm:p-5 scroll-mt-20" data-testid="slip-form">
        <form className="space-y-4" onSubmit={next}>
          <h2 className="text-lg font-semibold">{t('Neuer Arbeitsschein')}</h2>
          <Field label={t('Projekt')} htmlFor="slip-project">
            <ProjectSelect id="slip-project" projects={projects} value={form.projectId} onChange={(id) => pick(form.date, id)} />
          </Field>
          <div className="grid gap-4 sm:grid-cols-[1fr_auto]">
            <Field label={t('Kunde')} htmlFor="slip-customer">
              <input id="slip-customer" className="input" autoComplete="off" maxLength={160} value={form.customer} onChange={(e) => set({ customer: e.target.value })} />
            </Field>
            <Field label={t('Datum')} htmlFor="slip-date">
              <input id="slip-date" type="date" className="input" required min={addDays(today, -SLIP_DAYS)} max={today} value={form.date} onChange={(e) => pick(e.target.value, form.projectId)} />
            </Field>
          </div>
          <Field label={t('Was wurde gemacht?')} htmlFor="slip-done">
            <textarea id="slip-done" className="input" rows={3} maxLength={4000} value={form.done} onChange={(e) => set({ done: e.target.value })} />
          </Field>
          <Field label={t('Material, eine Zeile je Posten')} htmlFor="slip-material">
            <textarea id="slip-material" className="input" rows={3} maxLength={6000} value={form.material} onChange={(e) => set({ material: e.target.value })} />
          </Field>
          <div className="grid grid-cols-2 gap-x-3">
            <label htmlFor="slip-work" className="label">{t('Arbeit')}</label>
            <label htmlFor="slip-travel" className="label">{t('Fahrzeit')}</label>
            <div><DurationInput id="slip-work" value={form.work} onChange={(work) => set({ work })} /></div>
            <div><DurationInput id="slip-travel" value={form.travel} onChange={(travel) => set({ travel })} /></div>
          </div>
          {form.others.map((o, i) => {
            const change = (p: Partial<typeof o>) => set({ others: form.others.map((x, k) => (k === i ? { ...x, ...p } : x)) });
            return (
              <div key={i} className="grid grid-cols-[1fr_7rem_auto] gap-x-2 items-start" role="group" aria-label={t('Weitere Person')}>
                <input className="input" aria-label={t('Name')} placeholder={t('Name')} maxLength={80} value={o.label} onChange={(e) => change({ label: e.target.value })} autoFocus />
                <DurationInput id={`slip-other-${i}`} label={t('Stunden')} value={o.time} onChange={(time) => change({ time })} />
                <button type="button" className="btn-ghost btn-sm" aria-label={t('Entfernen')} onClick={() => set({ others: form.others.filter((_, k) => k !== i) })}><X className="w-4 h-4" /></button>
              </div>
            );
          })}
          {form.others.length < 15 && (
            <button type="button" className="btn-ghost btn-sm" onClick={() => set({ others: [...form.others, { label: '', time: '' }] })}>
              <Plus className="w-4 h-4" /> {t('Weitere Person')}
            </button>
          )}
          {problem}
          <div className="flex flex-col sm:flex-row gap-2">
            <button className="btn-primary">{t('Weiter zur Unterschrift')}</button>
            <button type="button" className="btn-ghost" onClick={() => { keepDraft(userId, null); setForm(null); }}>{t('Abbrechen')}</button>
          </div>
        </form>
      </div>
    );
  }
  return (
    <div ref={top} className="space-y-3 scroll-mt-20">
      {saved && (
        <div role="status" className="card p-4 flex flex-wrap items-center justify-between gap-3">
          <p className="font-medium">{saved === 'waiting' ? t('Gespeichert. Der Arbeitsschein wird gesendet, sobald du wieder Netz hast.') : t('Arbeitsschein Nr. {n} gespeichert.', { n: saved.no })}</p>
          {saved !== 'waiting' && (
            <button type="button" className="btn-secondary btn-sm" disabled={busy} onClick={() => share(saved)}>
              <Share2 className="w-4 h-4" /> {t('Dem Kunden schicken')}
            </button>
          )}
        </div>
      )}
      <button type="button" className="btn-primary w-full sm:w-auto" onClick={() => open()}>
        <Plus className="w-4 h-4" /> {t('Neuer Arbeitsschein')}
      </button>
      {missing.length > 0 && (
        <section className="card p-4" aria-labelledby="slips-missing" data-testid="slips-missing">
          <h2 id="slips-missing" className="text-sm font-semibold">{t('Gebucht und noch ohne Arbeitsschein')}</h2>
          <ul className="mt-1 divide-y divide-line">
            {missing.map((j) => {
              const project = projects.find((p) => p.id === j.projectId)!;
              return (
                <li key={`${j.date} ${j.projectId}`}>
                  <button type="button" className="w-full min-h-[48px] py-2 flex items-center justify-between gap-3 text-left text-sm" onClick={() => open(j)}>
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="block font-medium">{project.name}</span>
                      <span className="block text-muted tabular-nums">{fmtDate(j.date, { weekday: true, year: false }, t)}, {formatMinutes(j.work + j.travel)} h</span>
                    </span>
                    <ChevronRight className="w-4 h-4 shrink-0 text-muted" />
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </div>
  );
}
