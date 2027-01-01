'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import clsx from 'clsx';
import { Briefcase, CalendarDays, Clock, Coffee, Delete, Play, Square } from 'lucide-react';
import { Badge, Spinner } from '@/components/ui';
import { formatMinutes, toISODate } from '@/domain/time';
import { clockEnd, clockSeconds, maxClockMinutes, sameInstant, toClock, typedBreak, type TimerAction } from '@/lib/clock';
import { projectLabel } from '@/domain/project-label';
import { LanguageOf, useT } from '@/i18n/client';
import { de, HTML_LANG, LANG_NAMES, LANGS, tk, type Lang, type T } from '@/i18n/core';
import { loadT } from '@/i18n/load';
import { fmtDate, fmtDateLong, fmtTime, placeText } from '@/lib/format';
import { newId } from '@/lib/offline-queue';
import type { TabletView } from '@/lib/tablet';
import type { LeaveAct, LeaveView } from '@/lib/tablet-leave';
import type { TimesAct, TimesView } from '@/lib/tablet-times';
import { Jobs, type Job } from './Jobs';
import { Leave } from './Leave';
import { Back, type PageAnswer, type Person } from './parts';
import { Times } from './Times';

type Action = 'start' | 'switch' | 'stop' | 'break_start' | 'break_end';
type Step =
  | { kind: 'names' }
  | { kind: 'pin'; person: Person; error?: string }
  | { kind: 'open'; person: Person; pin: string; view: TabletView; notice?: string }
  /** Pages behind the clock: days off, and times that are wrong. `from` is the clock to go back to. */
  | { kind: 'leave'; from: Extract<Step, { kind: 'open' }>; view: LeaveView }
  | { kind: 'times'; from: Extract<Step, { kind: 'open' }>; view: TimesView }
  | { kind: 'done'; person: Person; title: string; text: string; rest?: string }
  /** After clocking, for whoever has something to read; the clock itself is closed already. */
  | { kind: 'news'; person: Person; pin: string; title: string; notices: TabletView['notices']; error?: string }
  | { kind: 'unsure'; person: Person; action: Action; at: string };
type Answer = { view: TabletView } | { error: string; status: number } | 'offline';

const PIN_LENGTH = 4;
/** Nobody signs out on a shared tablet, so an open screen closes by itself. */
const IDLE_MS = 30_000;
/** Longer while there is something to read, by the length of the text. */
const readingMs = (notices: TabletView['notices'] | undefined) => Math.min(IDLE_MS + (notices?.[0]?.body.length ?? 0) * 50, 150_000);
/** A second tap on a clock button must not confirm a notice that appears in its place. */
const NOTICE_LOCK_MS = 1_200;
/** Choosing days and times takes longer than clocking, and a calendar that is open sends no sign of life. */
const PAGE_MS = 90_000;
const DONE_MS = 5_000;
/** A tap that may not have arrived: long enough to read and to note the time. */
const UNSURE_MS = 60_000;
const REFRESH_MS = 60_000;
/** How long a tap is sent again while there is no connection; it counts once and with the time of the tap. */
const RETRY_MS = 120_000;
/** A connection that hangs counts as none. */
const TIMEOUT_MS = 10_000;
const RELOAD_MS = 12 * 3600_000;
const LETTERS_FROM = 20;

/** Status and content of an answer, null without one. AbortSignal.timeout is missing on older tablets. */
async function load<T>(url: string, init: RequestInit = {}): Promise<{ status: number; data: T & { error?: string } } | null> {
  const stop = new AbortController();
  const timer = window.setTimeout(() => stop.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(url, { cache: 'no-store', ...init, signal: stop.signal });
    return res.status >= 500 ? null : { status: res.status, data: await res.json() };
  } catch {
    return null;
  } finally {
    window.clearTimeout(timer);
  }
}
/** The texts of a language. They are a file of their own: when it does not come soon, the tablet goes on as it is. */
const speak = (lang: Lang): Promise<T | null> => Promise.race([loadT(lang).catch(() => null), new Promise<null>((r) => window.setTimeout(() => r(null), 4000))]);
/** What the pages behind the clock show and send; the name is also that of the route. */
interface Pages {
  leave: { view: LeaveView; act: LeaveAct };
  times: { view: TimesView; act: TimesAct };
}
type Page = keyof Pages;
type AskPage = <K extends Page>(kind: K, userId: string, pin: string, act?: Pages[K]['act']) => Promise<PageAnswer<Pages[K]['view']>>;
type Ask = (userId: string, pin: string, act?: TimerAction & { clientId: string; newProject?: { name: string } }, read?: string) => Promise<Answer>;

export function TabletClock({ people: initial, orgName, tabletName, timeZone, now: serverNow }: { people: Person[]; orgName: string; tabletName: string; timeZone: string; now: string }) {
  const [people, setPeople] = useState(initial);
  const [step, setStep] = useState<Step>({ kind: 'names' });
  const [busy, setBusy] = useState(false);
  const [offlineSince, setOfflineSince] = useState<string | null>(null);
  const [now, setNow] = useState(() => new Date(serverNow).getTime());
  // the clock of a tablet on the wall is often wrong; what counts is the time of the server
  const offset = useRef(0);
  const time = useCallback(() => Date.now() + offset.current, []);
  const loadedAt = useRef(0);
  const refreshedAt = useRef(0);
  const idle = step.kind === 'names';
  // chosen on the start screen; after the PIN the language of the person counts
  const [start, setStart] = useState({ t: de }); // in an object: React would call a function
  const [own, setOwn] = useState<{ t: T } | null>(null);
  // also while the PIN is asked for once more
  const { t } = idle ? start : (own ?? start);
  useEffect(() => {
    document.documentElement.lang = HTML_LANG[t.lang];
  }, [t.lang]);

  useEffect(() => {
    offset.current = new Date(serverNow).getTime() - Date.now();
    loadedAt.current = performance.now();
    const tick = window.setInterval(() => setNow(time()), 1000);
    return () => window.clearInterval(tick);
  }, [serverNow, time]);

  /** Every answer shows that there is a connection, and most tell the time. */
  const heard = useCallback((serverTime?: string) => {
    if (serverTime) offset.current = new Date(serverTime).getTime() - Date.now();
    setOfflineSince(null);
  }, []);
  const ask: Ask = useCallback(
    async (userId, pin, act, read) => {
      const r = await load<TabletView>('/api/tablet/clock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, pin, act, read }) });
      if (!r) return 'offline';
      if (r.status !== 200) {
        heard();
        return { error: r.data.error || tk('Das hat nicht geklappt.'), status: r.status };
      }
      heard(r.data.clock.asOf);
      return { view: r.data };
    },
    [heard],
  );
  const askPage: AskPage = useCallback(
    async <K extends Page>(kind: K, userId: string, pin: string, act?: Pages[K]['act']): Promise<PageAnswer<Pages[K]['view']>> => {
      const r = await load<Pages[K]['view']>(`/api/tablet/${kind}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ userId, pin, act, lang: t.lang }) });
      if (!r) return 'offline';
      heard();
      return r.status === 200 ? r.data : { error: r.data.error || tk('Das hat nicht geklappt.'), status: r.status };
    },
    [heard, t.lang],
  );
  const refresh = useCallback(async () => {
    refreshedAt.current = performance.now();
    const r = await load<{ now: string; people: Person[] }>('/api/tablet');
    if (r?.status === 401) return window.location.reload(); // removed in the administration
    if (r?.status !== 200) return setOfflineSince((since) => since ?? new Date(time()).toISOString());
    heard(r.data.now);
    setPeople(r.data.people);
  }, [time, heard]);
  useEffect(() => {
    if (!idle) return;
    // what counts is the time since the last answer, however many people were here meanwhile
    const run = async () => {
      if (refreshedAt.current && performance.now() - refreshedAt.current < REFRESH_MS) return;
      await refresh();
      // a page that is never closed gets new versions this way
      if (performance.now() - loadedAt.current > RELOAD_MS && (await load('/api/health'))?.status === 200) window.location.reload();
    };
    run();
    const timer = window.setInterval(run, 5000);
    window.addEventListener('online', refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('online', refresh);
    };
  }, [idle, refresh]);
  useScreenOn();

  // counts taps and changes of the person: a language that comes too late is not used any more
  const turn = useRef(0);
  const home = useCallback(() => setStep({ kind: 'names' }), []);
  const before = useRef<Step['kind']>('names');
  useEffect(() => {
    // whoever comes next finds German again; somebody who only tapped the wrong name keeps the language
    if (step.kind === 'names' && before.current !== 'names' && (own || before.current !== 'pin')) setStart({ t: de });
    if (step.kind === 'names') (turn.current++, setOwn(null));
    before.current = step.kind;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- when the step changes, not when the person's language comes
  }, [step.kind]);
  useEffect(() => {
    if (!idle || start.t.lang === 'de') return;
    let timer = 0;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => (turn.current++, setStart({ t: de })), IDLE_MS);
    };
    restart();
    window.addEventListener('pointerdown', restart);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('pointerdown', restart);
    };
  }, [idle, start]);
  // a tablet that was switched off or put away shows nobody's page when it comes back
  useEffect(() => {
    const change = () => {
      if (document.visibilityState === 'visible') refresh();
      else if (!busy && step.kind !== 'unsure') home();
    };
    document.addEventListener('visibilitychange', change);
    return () => document.removeEventListener('visibilitychange', change);
  }, [busy, step.kind, home, refresh]);
  // an answer that came while the screen was dark
  useEffect(() => {
    if (!busy && !idle && step.kind !== 'unsure' && document.visibilityState === 'hidden') home();
  }, [busy, idle, step, home]);
  useEffect(() => {
    if (idle || busy) return;
    let timer = 0;
    const restart = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(home, step.kind === 'done' ? (step.rest ? 2 * DONE_MS : DONE_MS) : step.kind === 'unsure' ? UNSURE_MS : step.kind === 'leave' || step.kind === 'times' ? PAGE_MS : step.kind === 'news' ? readingMs(step.notices) : step.kind === 'open' ? readingMs(step.view.notices) : IDLE_MS);
    };
    restart();
    if (step.kind === 'done') return () => window.clearTimeout(timer);
    const events = ['pointerdown', 'keydown', 'input'] as const;
    events.forEach((e) => window.addEventListener(e, restart));
    return () => {
      window.clearTimeout(timer);
      events.forEach((e) => window.removeEventListener(e, restart));
    };
  }, [step, idle, busy, home]);

  const enter = async (person: Person, pin: string) => {
    setBusy(true);
    const a = await ask(person.id, pin);
    if (a !== 'offline' && 'view' in a) {
      const mine = turn.current;
      const spoken = a.view.lang && (await speak(a.view.lang));
      if (mine === turn.current) setOwn(spoken ? { t: spoken } : null);
    }
    setBusy(false);
    if (a !== 'offline' && 'error' in a && a.status === 401) return window.location.reload();
    const next: Step = a === 'offline' ? { kind: 'pin', person, error: tk('Keine Verbindung zum Server. Bitte gleich nochmals versuchen.') } : 'error' in a ? { kind: 'pin', person, error: a.error } : { kind: 'open', person, pin, view: a.view };
    // an answer that comes late never opens a page in front of somebody else
    setStep((cur) => (cur.kind === 'pin' && cur.person.id === person.id ? next : cur));
  };

  /** Confirms a notice that was shown after clocking, then the next one or the names. */
  const readNews = async (from: Extract<Step, { kind: 'news' }>, id: string) => {
    setBusy(true);
    const a = await ask(from.person.id, from.pin, undefined, id);
    setBusy(false);
    if (a !== 'offline' && 'error' in a && a.status === 401) return window.location.reload();
    // a server that is just being updated may not know notices yet
    const next: Step = a === 'offline' || ('view' in a && !a.view.notices) ? { ...from, error: NOT_CONFIRMED } : 'error' in a ? (PIN_OVER.includes(a.status) ? { kind: 'pin', person: from.person, error: a.error } : { ...from, error: a.error }) : a.view.notices.length ? { ...from, error: undefined, notices: a.view.notices } : { kind: 'names' };
    setStep((cur) => (cur === from ? next : cur));
  };

  const pick = async (lang: Lang) => {
    const mine = ++turn.current;
    const t = await speak(lang);
    if (t && mine === turn.current) setStart({ t });
  };

  const page = (from: Extract<Step, { kind: 'open' }>) => ({ person: from.person, onBusy: setBusy, onBack: () => setStep(from), onPin: (error: string) => setStep({ kind: 'pin', person: from.person, error }) });

  const clockBar = (
    <header className={clsx('bg-brand text-brand-fg flex landscape:flex-col landscape:justify-between items-end landscape:items-start justify-between gap-x-6 p-5 sm:p-8', !idle && 'max-sm:portrait:py-3')}>
      <div className="font-semibold landscape:order-1 max-landscape:text-right [overflow-wrap:anywhere]">
        {orgName}
        <div className="font-normal opacity-80 text-sm">{tabletName}</div>
      </div>
      <div className="landscape:order-2 max-landscape:order-first">
        <time className={clsx('block font-bold tabular-nums tracking-tight leading-none text-6xl sm:text-8xl landscape:text-[clamp(3.5rem,11vw,9rem)]', !idle && 'max-sm:portrait:text-4xl')} suppressHydrationWarning>
          {fmtTime(new Date(now).toISOString(), timeZone)}
        </time>
        <div className="mt-2 text-sm sm:text-lg opacity-90 whitespace-nowrap first-letter:uppercase" suppressHydrationWarning>
          {fmtDateLong(toISODate(new Date(now), timeZone), t)}
        </div>
      </div>
    </header>
  );

  return (
    <LanguageOf t={t}>
      <div className="min-h-screen min-h-dvh bg-paper grid grid-rows-[auto_1fr] landscape:grid-rows-1 landscape:grid-cols-[minmax(15rem,2fr)_3fr] select-none">
        {clockBar}
        <main className="p-4 sm:p-8 landscape:max-h-screen landscape:max-h-dvh landscape:overflow-y-auto min-w-0">
          {offlineSince && step.kind === 'names' && (
            <p role="status" className="mb-4 rounded-lg bg-amber-100 text-amber-900 px-4 py-3">
              {t('Seit {time} keine Verbindung. Stempeln geht wieder, sobald sie da ist.', { time: fmtTime(offlineSince, timeZone) })}
            </p>
          )}
          {step.kind === 'names' && (
            <>
              <Languages now={start.t.lang} onPick={pick} />
              <Names people={people} onPick={(person) => setStep({ kind: 'pin', person })} />
            </>
          )}
          {step.kind === 'pin' && <PinPad key={step.person.id} person={step.person} error={step.error} busy={busy} onBack={home} onPin={(pin) => enter(step.person, pin)} />}
          {step.kind === 'leave' && <Leave {...page(step.from)} view={step.view} ask={(act) => askPage('leave', step.from.person.id, step.from.pin, act)} onView={(view) => setStep((cur) => (cur.kind === 'leave' && cur.from === step.from ? { ...cur, view } : cur))} />}
          {step.kind === 'times' && <Times {...page(step.from)} view={step.view} ask={(act) => askPage('times', step.from.person.id, step.from.pin, act)} onView={(view) => setStep((cur) => (cur.kind === 'times' && cur.from === step.from ? { ...cur, view } : cur))} />}
          {step.kind === 'open' && <Own step={step} now={now} time={time} ask={ask} askPage={askPage} timeZone={timeZone} onBusy={setBusy} onStep={setStep} />}
          {step.kind === 'unsure' && (
            <div className="max-w-2xl mx-auto" role="alert" data-testid="tablet-unsure">
              <p className="text-xl text-muted">{step.person.name}</p>
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight">
                {t('„{what}“ um {time} ist nicht bestätigt', { what: t(TITLES[step.action]), time: fmtTime(step.at, timeZone) })}
              </h1>
              <p className="text-xl mt-3">{t('Es gab keine Verbindung. Melde dich hier nochmals an, sobald sie wieder da ist, und schau nach, ob die Zeit gebucht ist. Wenn nicht, melde sie dort unter „Zeit stimmt nicht“.')}</p>
              <button className="btn-primary mt-6 !min-h-[72px] !px-8 text-xl" onClick={home}>
                {t('Verstanden')}
              </button>
            </div>
          )}
          {step.kind === 'news' && (
            <div className="max-w-2xl mx-auto" data-testid="tablet-news">
              <Back onClick={home} disabled={busy}>
                {t('Später lesen')}
              </Back>
              <p className="text-xl text-muted">{step.person.name}</p>
              <h1 className="text-3xl font-bold tracking-tight text-brand" role="status">
                {step.title}
              </h1>
              <Note notices={step.notices} timeZone={timeZone} busy={busy} onRead={(id) => readNews(step, id)} />
              {step.error && (
                <p role="alert" className="mt-4 text-lg text-red-700">
                  {t.msg(step.error)}
                </p>
              )}
            </div>
          )}
          {step.kind === 'done' && (
            <button className="w-full min-h-[50vh] flex flex-col items-center justify-center text-center gap-2" onClick={home} data-testid="tablet-done">
              <span className="text-xl text-muted">{step.person.name}</span>
              <span className="text-4xl sm:text-6xl font-bold tracking-tight text-brand" role="status">
                {step.title}
              </span>
              <span className="text-xl">{step.text}</span>
              {step.rest && <span className="mt-4 rounded-lg bg-amber-50 text-amber-900 px-4 py-3 text-xl">{step.rest}</span>}
            </button>
          )}
        </main>
      </div>
    </LanguageOf>
  );
}

/** Small, because most people are fine without it; it only counts until somebody signs in or walks away. */
function Languages({ now, onPick }: { now: Lang; onPick: (lang: Lang) => void }) {
  return (
    <div className="flex flex-wrap gap-1 mb-5" role="group" aria-label="Sprache / Language" data-testid="tablet-languages">
      {LANGS.map((l) => (
        <button key={l} lang={HTML_LANG[l]} className={clsx('btn !min-h-[48px] !px-2 text-sm', now === l ? 'bg-brand-soft text-brand' : 'text-muted')} aria-pressed={now === l} onClick={() => onPick(l)}>
          {LANG_NAMES[l]}
        </button>
      ))}
    </div>
  );
}

function Names({ people, onPick }: { people: Person[]; onPick: (p: Person) => void }) {
  const t = useT();
  const [letter, setLetter] = useState<string | null>(null);
  const first = (p: Person) => p.name.trim().slice(0, 1).toUpperCase();
  const letters = people.length > LETTERS_FROM ? [...new Set(people.map(first))].sort((a, b) => a.localeCompare(b, 'de')) : [];
  const shown = letter && letters.includes(letter) ? people.filter((p) => first(p) === letter) : people;
  // those who work here come first, where the tablet has a place of its own
  const [here, others] = [shown.filter((p) => p.here), shown.filter((p) => !p.here)];
  const groups = here.length && others.length ? [{ title: t('Arbeiten hier'), list: here }, { title: t('Alle anderen'), list: others }] : [{ title: null, list: shown }];
  if (!people.length)
    return (
      <div className="text-lg max-w-md">
        <h1 className="text-3xl font-bold tracking-tight">{t('Noch keine Namen')}</h1>
        <p className="mt-2 text-muted">{t('Hier steht, wer eine PIN hat. Ein Admin vergibt sie unter „Mitarbeiter“, „Stempeluhr“. Die Namen erscheinen dann von selbst.')}</p>
      </div>
    );
  return (
    <>
      <h1 className="text-3xl font-bold tracking-tight mb-4">{t('Wer bist du?')}</h1>
      {letters.length > 0 && (
        <div className="flex flex-wrap gap-2 mb-4" role="group" aria-label={t('Nach Anfangsbuchstaben')}>
          {[null, ...letters].map((l) => (
            <button key={l ?? 'all'} className={clsx('btn !px-4', letter === l ? 'bg-brand text-brand-fg' : 'bg-card border border-line')} aria-pressed={letter === l} onClick={() => setLetter(l)}>
              {l ?? t('Alle')}
            </button>
          ))}
        </div>
      )}
      {groups.map(({ title, list }) => (
        <section key={title ?? 'all'} className="mb-6 last:mb-0">
          {title && <h2 className="text-lg font-semibold mb-2">{title}</h2>}
          <ul className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))]">
            {list.map((p) => (
              <li key={p.id}>
                <button className="btn w-full h-full !min-h-[72px] !justify-start text-left text-lg bg-card border border-line active:bg-brand-soft [overflow-wrap:anywhere]" onClick={() => onPick(p)}>
                  {p.name}
                </button>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function PinPad({ person, error, busy, onBack, onPin }: { person: Person; error?: string; busy: boolean; onBack: () => void; onPin: (pin: string) => void }) {
  const t = useT();
  const [pin, setPin] = useState('');
  const [typed, setTyped] = useState(false); // the message stays until the next digit
  // digits can come faster than the screen is drawn, so they do not wait for it
  const digits = useRef('');
  const now = useRef({ busy, onPin, onBack });
  useLayoutEffect(() => {
    now.current = { busy, onPin, onBack };
  });
  const press = useCallback((key: string) => {
    if (now.current.busy) return;
    const next = key === 'back' ? digits.current.slice(0, -1) : digits.current + key;
    const full = next.length === PIN_LENGTH;
    digits.current = full ? '' : next;
    setPin(digits.current);
    setTyped(!full);
    if (!full) return;
    now.current.busy = true;
    now.current.onPin(next);
  }, []);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') press('back');
      else if (e.key === 'Escape' && !now.current.busy) now.current.onBack();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [press]);
  return (
    <div className="max-w-sm mx-auto">
      <Back onClick={onBack} disabled={busy}>
        {t('Andere Person')}
      </Back>
      <h1 className="text-3xl font-bold tracking-tight [overflow-wrap:anywhere]">{person.name}</h1>
      <p className="text-lg text-muted" id="pin-hint">
        {t('Gib deine PIN ein.')}
      </p>
      <div className="flex gap-4 my-5 h-6 items-center" role="status" aria-label={busy ? t('Wird geprüft') : t('{n} von {total} Ziffern eingegeben', { n: pin.length, total: PIN_LENGTH })}>
        {busy ? <Spinner className="!w-6 !h-6 text-brand" /> : Array.from({ length: PIN_LENGTH }, (_, i) => <span key={i} className={clsx('w-5 h-5 rounded-full border-2 border-brand', i < pin.length && 'bg-brand')} />)}
      </div>
      <div className="grid grid-cols-3 gap-3" role="group" aria-describedby="pin-hint">
        {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'back'].map((k) =>
          k === '' ? (
            <span key="gap" />
          ) : (
            <button key={k} type="button" className="btn !min-h-[68px] text-3xl bg-card border border-line active:bg-brand-soft tabular-nums" onClick={() => press(k)} disabled={busy} aria-label={k === 'back' ? t('Letzte Ziffer löschen') : k}>
              {k === 'back' ? <Delete className="w-7 h-7" /> : k}
            </button>
          ),
        )}
      </div>
      {error && !typed && (
        <p role="alert" className="mt-4 text-lg text-red-700">
          {t.msg(error)}
        </p>
      )}
    </div>
  );
}

const NOT_CONFIRMED = tk('Nicht bestätigt: keine Verbindung. Bitte gleich nochmals versuchen.');
/** Answers after which the PIN has to be entered again. */
const PIN_OVER = [403, 429];

/** The newest unread notice; the next one follows when it is read. */
function Note({ notices, timeZone, busy, onRead }: { notices: TabletView['notices']; timeZone: string; busy: boolean; onRead: (id: string) => void }) {
  const t = useT();
  const n = notices?.[0];
  const [ready, setReady] = useState<string | null>(null);
  const id = n?.id;
  useEffect(() => {
    if (!id) return;
    const timer = window.setTimeout(() => setReady(id), NOTICE_LOCK_MS);
    return () => window.clearTimeout(timer);
  }, [id]);
  if (!n) return null;
  return (
    <section className="mt-6 card p-4 sm:p-5" data-testid="tablet-notice">
      <h2 className="font-semibold text-xl [overflow-wrap:anywhere]">{n.title}</h2>
      <p className="text-muted">
        {n.from && `${n.from}, `}
        {fmtDate(toISODate(n.createdAt, timeZone))}
      </p>
      <p className="mt-2 text-lg whitespace-pre-line [overflow-wrap:anywhere]">{n.body}</p>
      <div className="mt-3 flex flex-wrap items-center gap-4">
        <button className="btn-secondary !min-h-[60px] !px-8 text-xl" onClick={() => onRead(n.id)} disabled={busy || ready !== n.id}>
          {busy ? <Spinner /> : t('Gelesen')}
        </button>
        {notices.length > 1 && <span className="text-muted">{notices.length === 2 ? t('Danach noch eine Mitteilung') : t('Danach noch {n} Mitteilungen', { n: notices.length - 1 })}</span>}
      </div>
    </section>
  );
}

const TITLES: Record<Action, string> = { start: tk('Eingestempelt'), switch: tk('Auftrag gewechselt'), stop: tk('Ausgestempelt'), break_start: tk('Pause begonnen'), break_end: tk('Pause beendet') };

function Own({ step, now, time, ask, askPage, timeZone, onBusy, onStep }: { step: Extract<Step, { kind: 'open' }>; now: number; time: () => number; ask: Ask; askPage: AskPage; timeZone: string; onBusy: (b: boolean) => void; onStep: (s: Step) => void }) {
  const t = useT();
  const { person, pin, view } = step;
  const clock = toClock(view.clock);
  const seconds = clockSeconds(clock, now);
  const startedAt = clock.startedAt;
  const forgotten = !!startedAt && now - new Date(startedAt).getTime() > maxClockMinutes(clock.type) * 60_000;
  const running = startedAt ? (view.projects.find((p) => p.id === clock.projectId) ?? null) : null;
  /** For the clock that is about to start. */
  const [job, setJob] = useState<Job>(() => {
    const p = view.projects.find((x) => x.id === view.project);
    return p ? { id: p.id, name: projectLabel(p) } : null;
  });
  const [choosing, setChoosing] = useState(false);
  const jobs = view.projects.length > 0 || view.mayAdd;
  /** A few are chosen at a glance. */
  const few = view.projects.length <= 8 && !view.mayAdd;
  const [end, setEnd] = useState('');
  const [pause, setPause] = useState('');
  const [sending, setSending] = useState<'first' | 'again' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const left = useRef(false);
  const sent = useRef<{ action: Action; at: string } | null>(null);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
    };
  }, []);

  function leave() {
    left.current = true;
    onBusy(false);
    // whoever stops waiting has to know that the tap may be missing
    onStep(sent.current ? { kind: 'unsure', person, ...sent.current } : { kind: 'names' });
  }

  async function press(action: Action, { endedAt, breakMinutes, on = null }: { endedAt?: string; breakMinutes?: number; on?: Job } = {}) {
    const at = new Date(time()).toISOString();
    const act = { action, at, endedAt, breakMinutes, clientId: newId(), startedAt: action === 'start' ? undefined : (startedAt ?? undefined), ...(action !== 'start' && action !== 'switch' ? {} : on && !('id' in on) ? { newProject: { name: on.name } } : { projectId: on?.id ?? null }) };
    setError(null);
    sent.current = { action, at };
    setSending('first');
    onBusy(true);
    const until = Date.now() + RETRY_MS;
    let a = await ask(person.id, pin, act);
    while (a === 'offline' && Date.now() < until && !left.current) {
      setSending('again');
      await new Promise((r) => setTimeout(r, 3000));
      if (!left.current) a = await ask(person.id, pin, act);
    }
    if (left.current) return;
    if (a === 'offline') return leave();
    sent.current = null;
    setSending(null);
    onBusy(false);
    if ('error' in a) {
      if (a.status === 401) return window.location.reload();
      if (a.status === 403 || a.status === 404 || a.status === 429) return onStep({ kind: 'pin', person, error: a.error });
      // somebody else may have ended the clock meanwhile: show how it is now
      const fresh = await ask(person.id, pin);
      if (typeof fresh === 'object' && 'view' in fresh) onStep({ ...step, view: fresh.view });
      return setError(a.error);
    }
    const booked = action === 'stop' ? a.view.days.flatMap((d) => d.entries).find((e) => sameInstant(e.startAt, startedAt)) : undefined;
    if (endedAt) {
      setEnd('');
      setPause('');
      return onStep({ ...step, view: a.view, notice: t('Gebucht bis {time}.', { time: fmtTime(endedAt, timeZone) }) });
    }
    const text = [booked ? t('um {time}, {hours} h gebucht', { time: fmtTime(at, timeZone), hours: formatMinutes(booked.minutes) }) : t('um {time}', { time: fmtTime(at, timeZone) }), action === 'switch' && (on?.name ?? t('Kein Projekt'))].filter(Boolean).join(': ');
    onStep(a.view.notices?.length ? { kind: 'news', person, pin, title: `${t(TITLES[action])} ${text}`, notices: a.view.notices } : { kind: 'done', person, title: t(TITLES[action]), text, rest: resting(a.view) });
  }

  async function readNotice(id: string) {
    setError(null);
    setSending('first');
    onBusy(true);
    const a = await ask(person.id, pin, undefined, id);
    if (left.current) return;
    setSending(null);
    onBusy(false);
    if (a === 'offline' || ('view' in a && !a.view.notices)) return setError(NOT_CONFIRMED);
    if ('view' in a) return onStep({ ...step, view: a.view });
    if (a.status === 401) return window.location.reload();
    if (PIN_OVER.includes(a.status)) return onStep({ kind: 'pin', person, error: a.error });
    setError(a.error);
  }

  async function openPage(kind: Page) {
    setError(null);
    setSending('first');
    onBusy(true);
    const a = await askPage(kind, person.id, pin);
    if (left.current) return;
    setSending(null);
    onBusy(false);
    if (a === 'offline') return setError(tk('Keine Verbindung zum Server. Bitte gleich nochmals versuchen.'));
    if (!('error' in a)) return onStep({ kind, from: step, view: a } as Step);
    if (a.status === 401) return window.location.reload();
    if (PIN_OVER.includes(a.status)) return onStep({ kind: 'pin', person, error: a.error });
    setError(a.error);
  }

  function bookForgotten(e: FormEvent) {
    e.preventDefault();
    if (!startedAt || !/^\d{2}:\d{2}$/.test(end)) return setError(tk('Bitte gib die Uhrzeit an, zu der du aufgehört hast.'));
    const endedAt = clockEnd(startedAt, end, timeZone);
    if (new Date(endedAt).getTime() - new Date(startedAt).getTime() > maxClockMinutes(clock.type) * 60_000) return setError(t('Das wären mehr als {n} Stunden. Bitte prüfe die Uhrzeit.', { n: maxClockMinutes(clock.type) / 60 }));
    const breakMinutes = typedBreak(pause);
    if (breakMinutes === null) return setError(tk('Bitte die Pause in Minuten angeben, z. B. 30.'));
    press('stop', { endedAt, breakMinutes: breakMinutes || undefined });
  }

  const today = toISODate(new Date(now), timeZone);
  const moment = (iso: string) => `${toISODate(iso, timeZone) === today ? '' : `${fmtDate(toISODate(iso, timeZone), { weekday: true, year: false }, t)} `}${fmtTime(iso, timeZone)}`;
  const resting = (v: TabletView) => (v.restUntil ? t('Ruhezeit: Bitte fang erst ab {time} wieder an.', { time: moment(v.restUntil) }) : undefined);
  const big = 'w-full !min-h-[84px] text-2xl';
  const label = (icon: ReactNode, text: string) => (sending ? <Spinner /> : <>{icon} {text}</>);
  if (choosing)
    return (
      <Jobs
        view={view}
        current={startedAt ? clock.projectId : job && 'id' in job ? job.id : null}
        title={startedAt ? t('Womit geht es jetzt weiter?') : t('Auftrag wählen')}
        onBack={() => setChoosing(false)}
        onPick={(on) => {
          setChoosing(false);
          if (startedAt) press('switch', { on });
          else setJob(on);
        }}
      />
    );
  return (
    <div className="max-w-2xl mx-auto">
      <Back onClick={leave} disabled={sending === 'first'}>{sending === 'again' ? t('Abbrechen') : t('Fertig')}</Back>
      <h1 className="text-3xl font-bold tracking-tight [overflow-wrap:anywhere]">{person.name}</h1>
      <p className="text-xl mt-1" data-testid="tablet-status">
        {!startedAt
          ? t('Du bist nicht eingestempelt.')
          : forgotten
            ? t('Die Uhr läuft seit {time}. Wann hast du aufgehört?', { time: moment(startedAt) })
            : clock.breakStartedAt
              ? t('Pause seit {time}', { time: moment(clock.breakStartedAt) })
              : t('Eingestempelt seit {time}, bisher {hours} h', { time: moment(startedAt), hours: formatMinutes(Math.floor(seconds.worked / 60)) })}
      </p>
      {step.notice && <p role="status" className="mt-3 rounded-lg bg-emerald-50 text-emerald-900 px-4 py-3 text-lg">{step.notice}</p>}
      {!startedAt && resting(view) && <p className="mt-3 rounded-lg bg-amber-50 text-amber-900 px-4 py-3 text-lg">{resting(view)}</p>}

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {!startedAt ? (
          <>
            {jobs && few && (
              <select className="input !min-h-[60px] text-lg sm:col-span-2" value={job && 'id' in job ? job.id : ''} onChange={(e) => setJob(view.projects.find((p) => p.id === e.target.value) ?? null)} aria-label={t('Projekt / Kostenstelle')} disabled={!!sending}>
                <option value="">{t('Kein Projekt')}</option>
                {view.projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {projectLabel(p)}
                  </option>
                ))}
              </select>
            )}
            {jobs && !few && (
              <button type="button" className="btn-secondary sm:col-span-2 !min-h-[60px] text-lg [overflow-wrap:anywhere]" onClick={() => setChoosing(true)} disabled={!!sending}>
                <Briefcase className="w-6 h-6 shrink-0" /> {job?.name ?? t('Auftrag wählen')}
              </button>
            )}
            <button className={clsx('btn-primary sm:col-span-2', big)} onClick={() => press('start', { on: job })} disabled={!!sending}>
              {label(<Play className="w-7 h-7" />, t('Einstempeln'))}
            </button>
          </>
        ) : forgotten ? (
          <form className="sm:col-span-2 flex flex-wrap gap-3 items-end" onSubmit={bookForgotten}>
            <div>
              <label className="label" htmlFor="t-end">
                {t('Arbeitsende')}
              </label>
              <input id="t-end" type="time" className="input !min-h-[60px] !w-44 text-2xl tabular-nums" value={end} onChange={(e) => setEnd(e.target.value)} required />
            </div>
            {clock.breakMinutes === 0 && !clock.breakStartedAt && (
              <div>
                <label className="label" htmlFor="t-pause">
                  {t('Pause (min)')}
                </label>
                <input id="t-pause" inputMode="numeric" className="input !min-h-[60px] !w-28 text-2xl tabular-nums" value={pause} onChange={(e) => setPause(e.target.value)} placeholder="0" />
              </div>
            )}
            <button className="btn-primary !min-h-[60px] text-xl" disabled={!!sending}>
              {label(null, t('Buchen'))}
            </button>
          </form>
        ) : (
          <>
            {jobs && (
              <button className="btn-secondary sm:col-span-2 !min-h-[60px] text-lg flex-wrap [overflow-wrap:anywhere]" onClick={() => setChoosing(true)} disabled={!!sending} data-testid="tablet-switch">
                <Briefcase className="w-6 h-6 shrink-0" /> {running && <span className="font-normal">{projectLabel(running)}</span>} {running ? t('Auftrag wechseln') : t('Auftrag wählen')}
              </button>
            )}
            <button className={clsx('btn-secondary', big)} onClick={() => press(clock.breakStartedAt ? 'break_end' : 'break_start')} disabled={!!sending}>
              {clock.breakStartedAt ? label(<Play className="w-7 h-7" />, t('Pause beenden')) : label(<Coffee className="w-7 h-7" />, t('Pause beginnen'))}
            </button>
            <button className={clsx('btn-danger', big)} onClick={() => press('stop')} disabled={!!sending}>
              {label(<Square className="w-6 h-6" />, t('Ausstempeln'))}
            </button>
          </>
        )}
      </div>
      {sending === 'again' && <p role="status" className="mt-4 text-lg rounded-lg bg-amber-100 text-amber-900 px-4 py-3">{t('Keine Verbindung. Es wird weiter versucht, die Uhrzeit bleibt erhalten. Bitte noch kurz warten.')}</p>}
      {error && (
        <p role="alert" className="mt-4 text-lg text-red-700">
          {t.msg(error)}
        </p>
      )}

      <Note notices={view.notices} timeZone={timeZone} busy={!!sending} onRead={readNotice} />
      {/* what it is about is behind the button: others stand nearby */}
      <div className="mt-6 grid gap-3 min-[1100px]:grid-cols-2">
        <button className="btn-secondary !min-h-[60px] text-lg flex-wrap" onClick={() => openPage('leave')} disabled={!!sending} data-testid="tablet-open-leave">
          <CalendarDays className="w-6 h-6" /> {t('Urlaub und Zeitausgleich')}
          {view.leaveDecided && <Badge tone="blue">{t('Neue Entscheidung')}</Badge>}
        </button>
        <button className="btn-secondary !min-h-[60px] text-lg flex-wrap" onClick={() => openPage('times')} disabled={!!sending} data-testid="tablet-open-times">
          <Clock className="w-6 h-6" /> {t('Zeit stimmt nicht')}
          {view.timesDecided && <Badge tone="blue">{t('Neue Entscheidung')}</Badge>}
        </button>
      </div>
      {(view.days.length > 0 || view.shifts.length > 0) && (
        <div className="mt-8 grid gap-6 sm:grid-cols-2">
          {view.days.length > 0 && (
            <section>
              <h2 className="font-semibold mb-1">{t('Zuletzt gebucht')}</h2>
              <ul className="divide-y divide-line">
                {view.days.map((d) => (
                  <li key={d.date} className="py-2 flex justify-between gap-3 tabular-nums">
                    <span className="text-muted">{fmtDate(d.date, { weekday: true, year: false }, t)}</span>
                    <span className="text-right">
                      {d.entries.map((e, i) => (
                        <span key={i} className="block">
                          {e.startAt ? `${fmtTime(e.startAt, timeZone)} – ${e.endAt ? fmtTime(e.endAt, timeZone) : '…'}` : `${formatMinutes(e.minutes)} h`}
                          {e.breakMinutes > 0 && <span className="text-muted">, {t('{n} min Pause', { n: e.breakMinutes })}</span>}
                        </span>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {view.shifts.length > 0 && (
            <section>
              <h2 className="font-semibold mb-1">{t('Dein Dienstplan')}</h2>
              <ul className="divide-y divide-line">
                {view.shifts.map((s, i) => (
                  <li key={i} className="py-2 flex justify-between gap-3 tabular-nums">
                    <span className="text-muted">{fmtDate(s.date, { weekday: true, year: false }, t)}</span>
                    <span className="text-right">
                      {s.start} – {s.end}
                      {s.place && <span className="block text-sm text-muted [overflow-wrap:anywhere]">{placeText(s.place, t)}</span>}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </div>
  );
}

/** Keeps the screen from going dark where the browser allows it. */
function useScreenOn() {
  useEffect(() => {
    let lock: WakeLockSentinel | null = null;
    let gone = false;
    const hold = async () => {
      if (document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
      const next = await navigator.wakeLock.request('screen').catch(() => null);
      if (gone) next?.release();
      else lock = next;
    };
    hold();
    document.addEventListener('visibilitychange', hold);
    return () => {
      gone = true;
      document.removeEventListener('visibilitychange', hold);
      lock?.release();
    };
  }, []);
}
