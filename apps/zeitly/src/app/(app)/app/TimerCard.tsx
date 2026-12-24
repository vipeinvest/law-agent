'use client';
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Briefcase, Building2, Car, Coffee, Home, MapPin, Pause, Play, Square } from 'lucide-react';
import clsx from 'clsx';
import { DurationInput, durationToBook } from '@/components/HourInputs';
import { useQueue } from '@/components/QueuePanel';
import { addDays, formatMinutes, localDateTimeToInstant, toISODate } from '@/domain/time';
import { clockEnd, clockSeconds, maxClockMinutes, replay, toClock, type Clock, type ServerClock, type TimerAction } from '@/lib/clock';
import { fmtDate, fmtTime } from '@/lib/format';
import { deviceQueue } from '@/lib/offline-queue';
import { usePlaces } from '@/components/places';
import { placeKind, placeLabel, siteName } from '@/domain/places';
import type { EntryLocation } from '@/domain/types';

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
  const offered = list.includes(value) ? list : [...list, value];
  if (offered.length > AS_BUTTONS)
    return (
      <select className="input btn-sm w-auto max-w-full" value={value} onChange={(e) => onPick(e.target.value as EntryLocation)} aria-label="Arbeitsort">
        {offered.map((l) => (
          <option key={l} value={l}>
            {placeLabel(l)}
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
            <Icon className="w-4 h-4 shrink-0" /> <span className="truncate">{placeLabel(l)}</span>
          </button>
        );
      })}
    </>
  );
}

export function TimerCard({ userId, timeZone, initial, projects, recordMode, todayDate, hints, workedTodayMinutes, place }: { userId: string; timeZone: string; initial: ServerClock; projects: Project[]; recordMode: 'full' | 'duration_only'; todayDate: string; hints: string[]; workedTodayMinutes: number; /** most likely place, chosen beforehand */ place: EntryLocation }) {
  const router = useRouter();
  const queue = useQueue();
  // The page may come from the offline cache, so the newest server state known to the device counts, plus what still waits for transfer.
  const clock = useMemo(() => {
    const known = queue.clock?.userId === userId && queue.clock.state.asOf > initial.asOf ? queue.clock.state : initial;
    return replay(toClock(known), queue.pending.filter((i) => i.userId === userId).map((i) => i.body));
  }, [queue, initial, userId]);
  const onBreak = !!clock.breakStartedAt;
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [location, setLocation] = useState<EntryLocation>(clock.startedAt ? clock.location : place);
  const [type, setType] = useState<Clock['type']>(clock.type);
  const [projectId, setProjectId] = useState<string | null>(clock.projectId);
  const [note, setNote] = useState(clock.note ?? '');
  const [end, setEnd] = useState('');
  const [quick, setQuick] = useState({ duration: '', location: place, projectId: '' });

  useEffect(() => {
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(tick);
  }, []);
  useEffect(() => deviceQueue().noteServer(userId, initial), [userId, initial]);
  // another clock than before (offline copy replayed, started on another device): show its details
  useEffect(() => {
    if (!clock.startedAt) return;
    setType(clock.type);
    setProjectId(clock.projectId);
    setNote(clock.note ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clock.startedAt]);
  // also after a change that the server refused, or when it knows the place under another name
  useEffect(() => {
    if (clock.startedAt) setLocation(clock.location);
  }, [clock.startedAt, clock.location]);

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

  const live = clockSeconds(clock, now);
  const forgotten = !!clock.startedAt && now - new Date(clock.startedAt).getTime() > maxClockMinutes(clock.type) * 60_000;

  async function act(body: TimerAction) {
    setError(null);
    setNotice(null);
    const startedAt = body.action === 'start' ? undefined : (clock.startedAt ?? undefined);
    const res = await deviceQueue().act(userId, { ...body, at: new Date().toISOString(), startedAt }, () => onScreen.current && document.visibilityState === 'visible');
    if (res.status === 'refused') setError(res.message);
    const booked = deviceQueue().snapshot().clock;
    if (res.status === 'sent' && body.location && booked?.userId === userId && booked.state.running && booked.state.location !== body.location) setNotice(`„${placeLabel(body.location)}“ gibt es nicht mehr. Gebucht wird „${placeLabel(booked.state.location)}“, du kannst den Ort hier ändern.`);
    if (res.status !== 'waiting') router.refresh();
  }
  /** Start, Stopp and Pause wait for the answer; details of the running clock are sent alongside. */
  async function press(body: TimerAction) {
    setBusy(true);
    setNow(Date.now());
    await act(body).finally(() => setBusy(false));
  }

  /** The clock ran on after work: the person names the time they left, which is always less than a day after the start. */
  async function bookForgotten(e: FormEvent) {
    e.preventDefault();
    if (!clock.startedAt || !/^\d{2}:\d{2}$/.test(end)) return setError('Bitte gib die Uhrzeit an, zu der du aufgehört hast.');
    const endedAt = clockEnd(clock.startedAt, end, timeZone);
    if (new Date(endedAt).getTime() - new Date(clock.startedAt).getTime() > maxClockMinutes(clock.type) * 60_000) return setError(`Das wären mehr als ${maxClockMinutes(clock.type) / 60} Stunden. Bitte prüfe die Uhrzeit.`);
    await press({ action: 'stop', endedAt, note: note.trim() || null });
    setEnd('');
  }
  async function discardForgotten() {
    if (confirm('Uhr verwerfen? Die Zeit wird dann nicht gebucht.')) await press({ action: 'discard' });
  }

  const fmt = (sec: number) => {
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  };

  async function quickBook(e: FormEvent) {
    e.preventDefault();
    const d = durationToBook(quick.duration);
    if ('error' in d) return setError(d.error);
    setBusy(true);
    setError(null);
    const res = await fetch('/api/entries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ date: todayDate, durationMinutes: d.minutes, location: quick.location, projectId: quick.projectId || null, type: 'work' }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gebucht: Keine Verbindung. Bitte nochmals versuchen, sobald du online bist.');
    if (!res.ok) return setError((await res.json().catch(() => ({}))).error || 'Fehler');
    setQuick({ ...quick, duration: '' });
    router.refresh();
  }

  if (recordMode === 'duration_only' && !clock.startedAt) {
    return (
      <section className="card p-5">
        <div className="flex items-center justify-between mb-2">
          <h2 className="font-semibold">Tagesarbeitszeit erfassen</h2>
          <span className="text-xs text-muted">Nur Dauer (§ 26 Abs 3 AZG)</span>
        </div>
        <p className="text-sm text-muted mb-3">Heute bisher {formatMinutes(workedTodayMinutes)} h gebucht.</p>
        <form className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2" onSubmit={quickBook}>
          <DurationInput
            id="t-dur"
            className="text-lg font-semibold"
            label="Dauer"
            value={quick.duration}
            onChange={(duration) => {
              setError(null);
              setQuick({ ...quick, duration });
            }}
          />
          <button className="btn-primary" disabled={busy}>
            Buchen
          </button>
        </form>
        <div className="flex gap-2 mt-3 flex-wrap">
          <PlacePicker value={quick.location} onPick={(location) => setQuick({ ...quick, location })} />
          <select className="input btn-sm max-w-[200px]" value={quick.projectId} onChange={(e) => setQuick({ ...quick, projectId: e.target.value })} aria-label="Projekt">
            <option value="">Kein Projekt</option>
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
            {h}
          </p>
        ))}
      </section>
    );
  }

  if (forgotten && clock.startedAt) {
    const date = (iso: string) => fmtDate(toISODate(iso, timeZone), { weekday: true, year: false });
    return (
      <section className="card p-5 ring-2 ring-amber-400/60" data-testid="timer-forgotten">
        <h2 className="font-semibold">Ausstempeln vergessen?</h2>
        <p className="text-sm text-muted mt-1">
          Die Uhr läuft seit {date(clock.startedAt)}, {fmtTime(clock.startedAt, timeZone)}. Wann hast du aufgehört?
        </p>
        <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={bookForgotten}>
          <div>
            <label className="label" htmlFor="t-end">
              Arbeitsende
            </label>
            <input id="t-end" type="time" className="input w-36 tabular-nums" value={end} onChange={(e) => { setError(null); setEnd(e.target.value); }} required />
          </div>
          <button className="btn-primary" disabled={busy}>
            Buchen
          </button>
          <button type="button" className="btn-ghost text-red-700" onClick={discardForgotten} disabled={busy}>
            Uhr verwerfen
          </button>
        </form>
        {clock.breakMinutes > 0 && <p className="text-xs text-muted mt-2">Gestempelte Pausen: {clock.breakMinutes} min</p>}
        {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
      </section>
    );
  }

  return (
    <section className={clsx('card p-5 transition-colors', clock.running && !onBreak && 'ring-2 ring-brand/40', onBreak && 'ring-2 ring-amber-400/60')}>
      {/* on the phone the buttons stand below the time, so both always fit and are easy to hit */}
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4">
        <div>
          <div className="text-xs uppercase tracking-wide text-muted font-semibold">{clock.running ? (onBreak ? 'Pause läuft' : `Läuft seit ${fmtTime(clock.startedAt, timeZone)}`) : 'Nicht eingestempelt'}</div>
          <div className="text-5xl font-black tabular-nums tracking-tight mt-1" data-testid="timer-display">
            {fmt(live.worked)}
          </div>
          {clock.running && (
            <div className="text-xs text-muted mt-1">
              Pausen {Math.floor(live.breaks / 60)} min {onBreak && <span className="text-amber-700 font-medium">· aktuelle Pause {fmt(live.currentBreak)}</span>}
            </div>
          )}
        </div>
        <div className="grid grid-flow-col auto-cols-fr sm:grid-flow-row gap-2 shrink-0">
          {!clock.running ? (
            <button className="btn-primary h-14 px-6 text-base" onClick={() => press({ action: 'start', type, location, projectId, note: note.trim() || null })} disabled={busy} data-testid="timer-start">
              <Play className="w-5 h-5" /> Start
            </button>
          ) : (
            <>
              <button className="btn-danger h-14 sm:h-12" onClick={() => press({ action: 'stop', note: note.trim() || null })} disabled={busy} data-testid="timer-stop">
                <Square className="w-4 h-4" /> Stopp
              </button>
              {onBreak ? (
                <button className="btn-secondary h-14 sm:h-12" onClick={() => press({ action: 'break_end' })} disabled={busy}>
                  <Play className="w-4 h-4" /> Weiter
                </button>
              ) : (
                <button className="btn-secondary h-14 sm:h-12" onClick={() => press({ action: 'break_start' })} disabled={busy} data-testid="timer-break">
                  <Coffee className="w-4 h-4" /> Pause
                </button>
              )}
            </>
          )}
        </div>
      </div>

      <div className="mt-4 flex flex-wrap gap-2">
        <PlacePicker
          value={location}
          onPick={(l) => {
            setLocation(l);
            if (clock.running) act({ action: 'update', location: l });
          }}
        />
        <button
          type="button"
          onClick={() => {
            const t = type === 'travel' ? 'work' : 'travel';
            setType(t);
            if (clock.running) act({ action: 'update', type: t });
          }}
          className={clsx('btn btn-sm', type === 'travel' ? 'btn-secondary' : 'btn-ghost border border-line')}
          aria-pressed={type === 'travel'}
        >
          <Car className="w-4 h-4" /> Reisezeit
        </button>
      </div>
      <div className="mt-3 grid sm:grid-cols-2 gap-2">
        <select
          className="input"
          value={projectId ?? ''}
          onChange={(e) => {
            const v = e.target.value || null;
            setProjectId(v);
            if (clock.running) act({ action: 'update', projectId: v });
          }}
          aria-label="Projekt / Kostenstelle"
        >
          <option value="">Kein Projekt</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.code} – {p.name}
            </option>
          ))}
        </select>
        <input className="input" placeholder="Notiz (optional)" value={note} onChange={(e) => setNote(e.target.value)} onBlur={() => clock.running && note.trim() !== (clock.note ?? '') && act({ action: 'update', note: note.trim() || null })} maxLength={500} />
      </div>
      {error && <p className="text-sm text-red-700 mt-2">{error}</p>}
      {notice && (
        <p role="status" className="text-sm mt-2 text-amber-800 bg-amber-50 rounded-lg px-3 py-2">
          {notice}
        </p>
      )}
      {/* the hints belong to the clock as the server knows it */}
      {clock.running === initial.running && hints.map((h, i) => (
        <p key={i} className="text-sm mt-2 text-amber-800 bg-amber-50 rounded-lg px-3 py-2 flex gap-2">
          <Pause className="w-4 h-4 shrink-0 mt-0.5" /> {h}
        </p>
      ))}
    </section>
  );
}
