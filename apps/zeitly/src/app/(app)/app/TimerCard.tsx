'use client';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Briefcase, Building2, Car, Coffee, Home, MapPin, Pause, Play, Square } from 'lucide-react';
import clsx from 'clsx';
import { DurationInput, durationToBook } from '@/components/HourInputs';
import { useQueue } from '@/components/QueuePanel';
import { addDays, formatMinutes, localDateTimeToInstant, toISODate } from '@/domain/time';
import { clockEnd, clockSeconds, LONG_CLOCK_MINUTES, maxClockMinutes, replay, SETTLING_MINUTES, switchMoment, toClock, typedBreak, type Clock, type PlannedStop, type ServerClock, type TimerAction } from '@/lib/clock';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { fmtDate, fmtTime } from '@/lib/format';
import { refreshPage } from '@/lib/stored-page';
import { deviceQueue } from '@/lib/offline-queue';
import { usePlaces } from '@/components/places';
import { placeKind, placeText, siteName } from '@/domain/places';
import { isTravel, type EntryLocation } from '@/domain/types';

interface Project {
  id: string;
  code: string;
  name: string;
  color: string | null;
}

/** Up to this many places fit as buttons; more of them go into a list. */
const AS_BUTTONS = 5;
const ICONS = { office: Briefcase, remote: Home, field: MapPin } as const;
const iconOf = (l: EntryLocation) => (siteName(l) === null ? ICONS[placeKind(l)] : Building2);

function PlacePicker({ value, onPick }: { value: EntryLocation; onPick: (l: EntryLocation) => void }) {
  const { list } = usePlaces();
  const t = useT();
  const offered = list.includes(value) ? list : [...list, value];
  if (offered.length > AS_BUTTONS)
    return (
      <select className="input btn-sm w-auto max-w-full" value={value} onChange={(e) => onPick(e.target.value as EntryLocation)} aria-label={t('Arbeitsort')}>
        {offered.map((l) => (
          <option key={l} value={l}>
            {placeText(l, t)}
          </option>
        ))}
      </select>
    );
  return (
    <>
      {offered.map((l) => {
        const Icon = iconOf(l);
        return (
          <button key={l} type="button" onClick={() => onPick(l)} className={clsx('btn btn-sm max-w-full', value === l ? 'btn-secondary' : 'btn-ghost border border-line')} aria-pressed={value === l}>
            <Icon className="w-4 h-4 shrink-0" /> <span className="truncate">{placeText(l, t)}</span>
          </button>
        );
      })}
    </>
  );
}

type Details = Pick<Clock, 'location' | 'type' | 'projectId'>;

export function TimerCard({ over, userId, timeZone, initial, projects, recordMode, todayDate, hints, workedTodayMinutes, place, shift, planned }: { /** After the trial: the clock can be ended, no new one begun. */ over: boolean; userId: string; timeZone: string; initial: ServerClock; projects: Project[]; recordMode: 'full' | 'duration_only'; todayDate: string; hints: string[]; workedTodayMinutes: number; /** most likely place, chosen beforehand */ place: EntryLocation; /** the shift that a clock started now would be for */ shift?: { id: string; projectId: string | null }; /** end of the shift, when the clock was not stopped */ planned?: PlannedStop | null }) {
  const t = useT();
  const router = useRouter();
  const queue = useQueue();
  // The page may come from the offline cache, so the newest server state known to the device counts, plus what still waits for transfer.
  const clock = useMemo(() => {
    const known = queue.clock?.userId === userId && queue.clock.state.asOf > initial.asOf ? queue.clock.state : initial;
    return replay(toClock(known), queue.pending.filter((i) => i.userId === userId).map((i) => i.body));
  }, [queue, initial, userId]);
  const onBreak = !!clock.breakStartedAt;
  const [now, setNow] = useState(() => new Date(initial.asOf).getTime()); // the same on the server and in the browser
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  /** what the next start is for */
  const [draft, setDraft] = useState<Details>({ location: clock.startedAt ? clock.location : place, type: clock.type, projectId: clock.startedAt ? clock.projectId : (shift?.projectId ?? null) });
  /** picked for the running clock, but it is still open from when on it counts */
  const [change, setChange] = useState<Partial<Details> | null>(null);
  const [note, setNote] = useState(clock.note ?? '');
  const [end, setEnd] = useState('');
  const [pause, setPause] = useState('');
  /** A very long clock that was just stopped: the person may have left earlier. */
  const [long, setLong] = useState<{ date: string; until: string } | null>(null);
  const [quick, setQuick] = useState({ duration: '', location: place, projectId: '' });

  useEffect(() => {
    setNow(Date.now());
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  useEffect(() => deviceQueue().noteServer(userId, initial), [userId, initial]);
  // another clock than before (offline copy replayed, started on another device): show its details
  useEffect(() => {
    if (!clock.startedAt) return;
    setNote(clock.note ?? '');
    setChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock.startedAt]);
  // also after a change that the server refused, or when it knows the place under another name
  useEffect(() => {
    if (clock.startedAt) setDraft({ location: clock.location, type: clock.type, projectId: clock.projectId });
  }, [clock.startedAt, clock.location, clock.type, clock.projectId]);
  // the page stays open between two shifts: the next one may be somewhere else. Within one shift the person's choice stays.
  const upNext = JSON.stringify([shift?.id, shift?.projectId, place]);
  const shownFor = useRef(upNext);
  useEffect(() => {
    if (clock.startedAt || !shift || shownFor.current === upNext) return;
    shownFor.current = upNext;
    setDraft({ location: place, type: 'work', projectId: shift.projectId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock.startedAt, upNext]);

  // a refusal that arrives when this card is gone, or disappears with it, is listed by the queue instead
  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    const leave = () => deviceQueue().leaveButton(userId);
    window.addEventListener('pagehide', leave);
    return () => {
      onScreen.current = false;
      window.removeEventListener('pagehide', leave);
      leave();
    };
  }, [userId]);

  const { location, type, projectId }: Details = clock.running ? { ...clock, ...change } : draft;
  const changed = clock.running && (location !== clock.location || type !== clock.type || projectId !== clock.projectId);
  const live = clockSeconds(clock, now);
  /** A clock without a project was most likely started without thinking of it. */
  const sinceStart = changed && !clock.projectId && location === clock.location && type === clock.type;
  const forgotten = !!clock.startedAt && now - new Date(clock.startedAt).getTime() > maxClockMinutes(clock.type) * 60_000;

  async function act(body: TimerAction): Promise<boolean> {
    setError(null);
    setNotice(null);
    setLong(null);
    const startedAt = body.action === 'start' ? undefined : (clock.startedAt ?? undefined);
    const tapped = new Date().toISOString();
    const at = (body.action === 'switch' && startedAt && switchMoment(startedAt, tapped)) || tapped;
    const res = await deviceQueue().act(userId, { ...body, at, startedAt }, () => onScreen.current && document.visibilityState === 'visible');
    if (res.status === 'refused') setError(t.msg(res.message));
    const booked = deviceQueue().snapshot().clock;
    if (res.status === 'sent' && body.location && booked?.userId === userId && booked.state.running && booked.state.location !== body.location) setNotice(t('„{before}“ gibt es nicht mehr. Gebucht wird „{now}“, du kannst den Ort hier ändern.', { before: placeText(body.location, t), now: placeText(booked.state.location, t) }));
    if (res.status === 'sent' && body.action === 'stop' && !body.endedAt && startedAt && clock.type !== 'oncall' && new Date(at).getTime() - new Date(startedAt).getTime() > LONG_CLOCK_MINUTES * 60_000) setLong({ date: toISODate(startedAt, timeZone), until: at });
    if (res.status !== 'waiting') refreshPage(router);
    if (res.status !== 'refused' && (body.action === 'switch' || body.location || body.type || body.projectId !== undefined)) setChange(null);
    return res.status === 'sent';
  }
  /** Another project in the middle of the day must not rename the hours before it, so the person says from when on it counts. */
  function pick(patch: Partial<Details>) {
    if (!clock.startedAt || !clock.running) return setDraft({ ...draft, ...patch });
    if (!changed && Date.now() - new Date(clock.startedAt).getTime() < SETTLING_MINUTES * 60_000) return void act({ action: 'update', ...patch });
    setNotice(null);
    const next = { ...change, ...patch };
    setChange(next);
    if (Object.entries(next).every(([k, v]) => clock[k as keyof Details] === v)) saveNote();
  }
  /** A note typed while a change is open belongs to what comes now, so it waits for the answer. */
  function saveNote() {
    if (clock.running && note.trim() !== (clock.note ?? '')) void act({ action: 'update', note: note.trim() || null });
  }
  async function switchNow() {
    const at = clock.startedAt && switchMoment(clock.startedAt, new Date().toISOString());
    const sent = await press({ action: 'switch', location, type, projectId, note: note.trim() === (clock.note ?? '') ? undefined : note.trim() || null });
    if (at && sent) setNotice((n) => n ?? t('Bis {time} gebucht. Die Uhr läuft jetzt neu.', { time: fmtTime(at, timeZone) }));
  }
  /** Whoever picks something and taps Stopp right away means the whole time. */
  async function stop() {
    const details = changed && act({ action: 'update', location, type, projectId });
    // stored on the device right away, before the answer to the details: whoever closes the app now has clocked out
    await Promise.all([details, press({ action: 'stop', note: note.trim() || null })]);
  }
  /** Start, Stopp and Pause wait for the answer; details of the running clock are sent alongside. */
  async function press(body: TimerAction): Promise<boolean> {
    setBusy(true);
    setNow(Date.now());
    return act(body).finally(() => setBusy(false));
  }

  /** The clock ran on after work: the person names the time they left, which is always less than a day after the start. */
  async function bookForgotten(end: string, pause: string) {
    if (!clock.startedAt || !/^\d{2}:\d{2}$/.test(end)) return setError(t('Bitte gib die Uhrzeit an, zu der du aufgehört hast.'));
    const endedAt = clockEnd(clock.startedAt, end, timeZone);
    if (new Date(endedAt).getTime() - new Date(clock.startedAt).getTime() > maxClockMinutes(clock.type) * 60_000) return setError(t('Das wären mehr als {n} Stunden. Bitte prüfe die Uhrzeit.', { n: maxClockMinutes(clock.type) / 60 }));
    const breakMinutes = typedBreak(pause);
    if (breakMinutes === null) return setError(t('Bitte die Pause in Minuten angeben, z. B. 30.'));
    await press({ action: 'stop', endedAt, note: note.trim() || null, breakMinutes: breakMinutes || undefined });
    setEnd('');
    setPause('');
  }
  async function discardForgotten() {
    if (confirm(t('Uhr verwerfen? Die Zeit wird dann nicht gebucht.'))) await press({ action: 'discard' });
  }

  const fmt = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  async function quickBook(e: FormEvent) {
    e.preventDefault();
    const d = durationToBook(quick.duration, t);
    if ('error' in d) return setError(d.error);
    setBusy(true);
    setError(null);
    const res = await fetch('/api/entries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date: todayDate, durationMinutes: d.minutes, location: quick.location, projectId: quick.projectId || null, type: 'work' }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError(t('Nicht gebucht: Keine Verbindung. Bitte nochmals versuchen, sobald du online bist.'));
    if (!res.ok) return setError(t.msg((await res.json().catch(() => ({}))).error || tk('Speichern fehlgeschlagen.')));
    setQuick({ ...quick, duration: '' });
    refreshPage(router);
  }

  if (recordMode === 'duration_only' && !clock.startedAt) {
    return (
      <section className="card p-5">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-semibold">{t('Tagesarbeitszeit erfassen')}</h2>
          <span className="text-xs text-muted">{t('Nur Dauer')} (§ 26 Abs 3 AZG)</span>
        </div>
        <p className="text-sm text-muted mb-3">{t('Heute bisher {time} gebucht.', { time: `${formatMinutes(workedTodayMinutes)} h` })}</p>
        <form className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2" onSubmit={quickBook}>
          <DurationInput
            id="t-dur"
            className="text-lg font-semibold"
            label={t('Dauer')}
            value={quick.duration}
            onChange={(duration) => {
              setError(null);
              setQuick({ ...quick, duration });
            }}
          />
          <button className="btn-primary" disabled={busy}>
            {t('Buchen')}
          </button>
        </form>
        <div className="flex gap-2 mt-3 flex-wrap">
          <PlacePicker value={quick.location} onPick={(location) => setQuick({ ...quick, location })} />
          <select className="input btn-sm max-w-[200px]" value={quick.projectId} onChange={(e) => setQuick({ ...quick, projectId: e.target.value })} aria-label={t('Projekt')}>
            <option value="">{t('Kein Projekt')}</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.code} – {p.name}
              </option>
            ))}
          </select>
        </div>
        {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
        {hints.map((h, i) => (
          <p key={i} className="text-sm mt-2 text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
            {t.msg(h)}
          </p>
        ))}
      </section>
    );
  }

  if (forgotten && clock.startedAt) {
    const breakClocked = clock.breakMinutes > 0 || !!clock.breakStartedAt;
    const date = (iso: string) => fmtDate(toISODate(iso, timeZone), { weekday: true, year: false }, t);
    return (
      <section className="card p-5 ring-2 ring-amber-400/60" data-testid="timer-forgotten">
        <h2 className="font-semibold">{t('Ausstempeln vergessen?')}</h2>
        <p className="text-sm text-muted mt-1">
          {t('Die Uhr läuft seit {time}. Wann hast du aufgehört?', { time: `${date(clock.startedAt)}, ${fmtTime(clock.startedAt, timeZone)}` })}
        </p>
        {planned && (
          <button type="button" className="btn-secondary mt-3" onClick={() => bookForgotten(planned.end, breakClocked ? '' : String(planned.breakMinutes))} disabled={busy} data-testid="stop-as-planned">
            {[t('Wie geplant: {time}', { time: planned.end }), !breakClocked && planned.breakMinutes > 0 && t('Pause {time}', { time: t('{n} min', { n: planned.breakMinutes }) })].filter(Boolean).join(', ')}
          </button>
        )}
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); bookForgotten(end, pause); }}>
          <div>
            <label className="label" htmlFor="t-end">
              {t('Arbeitsende')}
            </label>
            <input id="t-end" type="time" className="input w-36 tabular-nums" value={end} onChange={(e) => { setError(null); setEnd(e.target.value); }} required />
          </div>
          {!breakClocked && (
            <div>
              <label className="label" htmlFor="t-pause">
                {t('Pause (min)')}
              </label>
              <input id="t-pause" inputMode="numeric" className="input w-24 tabular-nums" value={pause} onChange={(e) => { setError(null); setPause(e.target.value); }} placeholder="0" />
            </div>
          )}
          <button className="btn-primary" disabled={busy}>
            {t('Buchen')}
          </button>
          <button type="button" className="btn-ghost text-red-700" onClick={discardForgotten} disabled={busy}>
            {t('Uhr verwerfen')}
          </button>
        </form>
        {clock.breakMinutes > 0 && <p className="text-xs text-muted mt-2">{t('Gestempelte Pausen: {n} min', { n: clock.breakMinutes })}</p>}
        {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
      </section>
    );
  }

  return (
    <section className={clsx('card p-5 transition-colors', clock.running && !onBreak && 'ring-2 ring-brand/40', onBreak && 'ring-2 ring-amber-400/60')}>
      {/* on the phone the buttons stand below the time, so both always fit and are easy to hit */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted font-semibold">{clock.running ? (onBreak ? t('Pause läuft') : t('Läuft seit {time}', { time: fmtTime(clock.startedAt, timeZone) })) : t('Nicht eingestempelt')}</div>
          <div className="text-5xl font-black tabular-nums tracking-tight mt-1" data-testid="timer-display">
            {fmt(live.worked)}
          </div>
          {clock.running && (
            <div className="text-xs text-muted mt-1">
              {t('Pausen {n} min', { n: Math.floor(live.breaks / 60) })} {onBreak && <span className="text-amber-700 font-medium">· {t('aktuelle Pause {time}', { time: fmt(live.currentBreak) })}</span>}
            </div>
          )}
          {clock.running && workedTodayMinutes > 0 && toISODate(clock.startedAt!, timeZone) === todayDate && <div className="text-xs text-muted mt-1">{t('Heute davor gebucht: {time}', { time: `${formatMinutes(workedTodayMinutes)} h` })}</div>}
        </div>
        <div className="grid grid-flow-col auto-cols-fr sm:grid-flow-row gap-2 shrink-0">
          {!clock.running ? (
            <button className="btn-primary h-14 px-6 text-base" onClick={() => press({ action: 'start', type, location, projectId, note: note.trim() || null })} disabled={busy} data-testid="timer-start">
              <Play className="w-5 h-5" /> {t('Start')}
            </button>
          ) : (
            <>
              <button className="btn-danger h-14 sm:h-12" onClick={stop} disabled={busy} data-testid="timer-stop">
                <Square className="w-4 h-4 shrink-0" /> {t('Stopp')}
              </button>
              {onBreak ? (
                <button className="btn-secondary h-14 sm:h-12" onClick={() => press({ action: 'break_end' })} disabled={busy}>
                  <Play className="w-4 h-4 shrink-0" /> {t('Weiter')}
                </button>
              ) : (
                <button className="btn-secondary h-14 sm:h-12" onClick={() => press({ action: 'break_start' })} disabled={busy} data-testid="timer-break">
                  <Coffee className="w-4 h-4 shrink-0" /> {t('Pause')}
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <PlacePicker
          value={location}
          onPick={(l) => pick({ location: l })}
        />
        <button
          type="button"
          onClick={() => pick({ type: isTravel(type) ? 'work' : 'travel' })}
          className={clsx('btn btn-sm', isTravel(type) ? 'btn-secondary' : 'btn-ghost border border-line')}
          aria-pressed={isTravel(type)}
        >
          <Car className="w-4 h-4" /> {t('Reisezeit')}
        </button>
        {isTravel(type) && (
          <label className="btn btn-sm btn-ghost border border-line gap-2">
            <input type="checkbox" checked={type === 'ride'} onChange={(e) => pick({ type: e.target.checked ? 'ride' : 'travel' })} /> {t('Nicht selbst gefahren')}
          </label>
        )}
      </div>
      <div className="mt-3 grid sm:grid-cols-2 gap-2">
        <select
          className="input"
          value={projectId ?? ''}
          onChange={(e) => pick({ projectId: e.target.value || null })}
          aria-label={t('Projekt / Kostenstelle')}
        >
          <option value="">{t('Kein Projekt')}</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} – {p.name}
            </option>
          ))}
        </select>
        <input className="input" placeholder={t('Notiz (optional)')} value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => !changed && saveNote()} maxLength={500} />
      </div>
      {changed && (
        <fieldset className="mt-3 rounded-lg bg-amber-50 border border-amber-200 p-3 text-sm" data-testid="timer-change">
          <legend className="sr-only">{t('Ab wann gilt das?')}</legend>
          <p className="font-medium" role="status">
            {t('Ab wann gilt das?')}
          </p>
          <div className="mt-2 grid grid-cols-2 gap-2">
            {!over && (
              <button type="button" className={clsx(sinceStart ? 'btn-secondary' : 'btn-primary', 'h-12')} onClick={switchNow} disabled={busy}>
                {t('Ab jetzt')}
              </button>
            )}
            <button type="button" className={clsx(sinceStart ? 'btn-primary' : 'btn-secondary', 'h-12')} onClick={() => press({ action: 'update', location, type, projectId, note: note.trim() || null })} disabled={busy}>
              {t('Schon seit {time}', { time: fmtTime(clock.startedAt, timeZone) })}
            </button>
          </div>
          <p className="text-muted mt-2">
            {!over && (onBreak ? t('„Ab jetzt“ beendet die Pause, bucht die Zeit bisher und startet die Uhr neu.') : t('„Ab jetzt“ bucht die Zeit bisher und startet die Uhr neu.'))}{' '}
            <button type="button" className="underline" onClick={() => { setChange(null); saveNote(); }} disabled={busy}>
              {t('Abbrechen')}
            </button>
          </p>
        </fieldset>
      )}
      {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
      {notice && (
        <p role="status" className="text-sm mt-2 text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
          {notice}
        </p>
      )}
      {long && !clock.running && (
        <p role="status" className="text-sm mt-2 text-amber-800 bg-amber-50 rounded-lg px-3 py-2" data-testid="timer-long">
          {t('Gebucht bis {time}.', { time: fmtTime(long.until, timeZone) })} {t('Hast du schon früher aufgehört?')}{' '}
          <Link className="underline font-medium" href={`/app/woche?d=${long.date}`}>
            {t('Zeit ausbessern')}
          </Link>
        </p>
      )}
      {/* the hints belong to the clock as the server knows it */}
      {clock.running === initial.running && hints.map((h, i) => (
        <p key={i} className="text-sm mt-2 text-amber-800 bg-amber-50 rounded-lg px-3 py-2 flex gap-2">
          <Pause className="w-4 h-4 shrink-0 mt-0.5" /> {t.msg(h)}
        </p>
      ))}
    </section>
  );
}
