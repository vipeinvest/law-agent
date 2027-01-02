'use client';
import { useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { CloudOff, RotateCcw, TriangleAlert } from 'lucide-react';
import { refreshPage } from '@/lib/stored-page';
import { deviceQueue, EMPTY_SNAPSHOT, type FailedShift, type QueueItem, type QueueSnapshot, type WaitReason } from '@/lib/offline-queue';
import { toISODate } from '@/domain/time';
import { MAX_ACTION_AGE_HOURS, replay, sameInstant, toClock } from '@/lib/clock';
import { fmtDate, fmtTime } from '@/lib/format';
import { useT } from '@/i18n/client';
import { tk, type T } from '@/i18n/core';

const subscribe = (l: () => void) => deviceQueue().subscribe(l);

/** Queue of this device; empty while rendering on the server. */
export function useQueue(): QueueSnapshot {
  return useSyncExternalStore(subscribe, () => deviceQueue().snapshot(), () => EMPTY_SNAPSHOT);
}

const ACTION_LABELS: Record<string, string> = { start: tk('Start'), stop: tk('Stopp'), break_start: tk('Pause'), break_end: tk('Weiter'), update: tk('Änderung (Ort, Projekt oder Notiz)'), switch: tk('Wechsel (Ort, Projekt oder Reise)'), discard: tk('Uhr verwerfen') };
const count = (n: number, t: T) => (n === 1 ? t('1 Stempelung wartet') : t('{n} Stempelungen warten', { n }));

function reasonText(reason: WaitReason | null, n: number, t: T): string {
  const waiting = count(n, t);
  if (reason === 'login') return n === 1 ? t('{waiting}. Bitte melde dich an, dann wird sie übertragen.', { waiting }) : t('{waiting}. Bitte melde dich an, dann werden sie übertragen.', { waiting });
  if (reason === 'other_user') return t('{waiting}. Auf diesem Gerät ist gerade ein anderes Konto angemeldet. Bitte melde dich mit deinem Konto an.', { waiting });
  if (reason === 'server') return t('{waiting}. Der Server antwortet gerade nicht, wir versuchen es weiter.', { waiting });
  return t('{waiting} auf Übertragung, sobald du wieder online bist.', { waiting });
}

const moment = (iso: string, timeZone: string, t: T) => `${fmtDate(toISODate(iso, timeZone), { weekday: true, year: false }, t)} ${fmtTime(iso, timeZone)}`;
const when = (item: QueueItem, timeZone: string, t: T) => (item.body.at ? moment(item.body.at, timeZone, t) : '');

/** The server does not book these any more, so sending again is pointless. */
const tooOld = (f: FailedShift) => !!f.items[0].body.at && Date.now() - new Date(f.items[0].body.at).getTime() > MAX_ACTION_AGE_HOURS * 3600_000;

/** Only place, project or note of a running clock: the time itself is not affected. */
const onlyDetails = (f: FailedShift) => f.items.every((i) => i.body.action === 'update' || i.body.action === 'switch');

/** Actions of this person that still wait or were refused. Shows nothing while all is transferred. */
export function QueuePanel({ userId, timeZone }: { userId: string; timeZone: string }) {
  const t = useT();
  const router = useRouter();
  const q = useQueue();
  const [busy, setBusy] = useState(false);
  const pending = q.pending.filter((i) => i.userId === userId);
  const failed = q.failed.filter((f) => f.userId === userId);
  const clock = q.clock?.userId === userId ? replay(toClock(q.clock.state), pending.map((i) => i.body)) : null;

  /** Start of the running clock that this refused stop should have ended. */
  function stillRunning(f: FailedShift): string | null {
    const [first] = f.items;
    if (!clock?.startedAt || first.body.action === 'start') return null;
    if (first.body.startedAt && !sameInstant(first.body.startedAt, clock.startedAt)) return null;
    return first.body.action === 'stop' || tooOld(f) ? clock.startedAt : null;
  }

  async function again(id?: string) {
    setBusy(true);
    const res = id ? await deviceQueue().retry(userId, id) : await deviceQueue().flush(userId);
    setBusy(false);
    if (res.sent) refreshPage(router);
  }
  async function discardClock(startedAt: string) {
    if (!confirm(t('Laufende Uhr verwerfen? Die Zeit seit {time} wird nicht gebucht.', { time: moment(startedAt, timeZone, t) }))) return;
    setBusy(true);
    await deviceQueue().act(userId, { action: 'discard', at: new Date().toISOString(), startedAt }, () => false);
    setBusy(false);
    refreshPage(router);
  }

  return (
    <>
      {pending.length > 0 && q.reason && (
        <section className="card p-4 mb-4 border-amber-300 bg-amber-50 text-sm" data-testid="queue-pending" role="status">
          <div className="flex items-start gap-3">
            <CloudOff className="w-5 h-5 shrink-0 text-amber-700" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{reasonText(q.reason, pending.length, t)}</p>
              <p className="text-muted tabular-nums mt-0.5">{pending.filter((i) => i.body.action !== 'update').slice(-4).map((i) => `${t(ACTION_LABELS[i.body.action])} ${when(i, timeZone, t)}`).join(' · ')}</p>
              {(q.reason === 'login' || q.reason === 'other_user') && (
                <a className="btn-primary btn-sm mt-2" href="/login?next=/app">
                  {t('Anmelden')}
                </a>
              )}
              {q.reason === 'server' && (
                <button className="btn-secondary btn-sm mt-2" onClick={() => again()} disabled={busy}>
                  <RotateCcw className="w-4 h-4" /> {t('Jetzt senden')}
                </button>
              )}
            </div>
          </div>
        </section>
      )}
      {failed.length > 0 && (
        <section className="card p-4 mb-4 border-red-200 text-sm" data-testid="queue-failed" role="alert">
          <h2 className="font-semibold flex items-center gap-2">
            <TriangleAlert className="w-5 h-5 shrink-0 text-red-700" /> {t('Nicht übertragen')}
          </h2>
          <p className="text-muted mt-1">
            {failed.every(onlyDetails) ? t('Ort, Projekt oder Notiz wurde nicht geändert. Die Arbeitszeit ist davon nicht betroffen.') : t('Diese Stempelungen sind noch nicht gebucht. Sende sie nochmals oder trag die Zeit von Hand nach und verwirf sie dann hier.')}
          </p>
          <ul className="divide-y divide-line mt-2">
            {failed.map((f) => {
              const started = f.items[0].body.startedAt;
              const first = started ?? f.items.find((i) => i.body.at)?.body.at;
              const running = stillRunning(f);
              return (
                <li key={f.id} className="py-3 last:pb-0">
                  <ul className="tabular-nums">
                    {f.items.map((i) => (
                      <li key={i.id} data-testid="queue-failed-line">
                        <span className="font-medium">{t(ACTION_LABELS[i.body.action])}</span> · {when(i, timeZone, t)}
                      </li>
                    ))}
                  </ul>
                  {started && !running && <p className="text-muted tabular-nums">{t('Uhr gestartet: {time}', { time: moment(started, timeZone, t) })}</p>}
                  <p className="text-red-700 mt-1">{t.msg(f.message)}</p>
                  {running && (
                    <p className="mt-1 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2" data-testid="queue-clock-running">
                      {t('Die Uhr läuft noch, seit {time}. Trag die Arbeitszeit nach und verwirf die Uhr, sonst wird doppelt gebucht.', { time: moment(running, timeZone, t) })}
                    </p>
                  )}
                  <div className="flex flex-wrap gap-2 mt-2">
                    {!tooOld(f) && (
                      <button className="btn-secondary btn-sm" onClick={() => again(f.id)} disabled={busy}>
                        <RotateCcw className="w-4 h-4" /> {t('Nochmals senden')}
                      </button>
                    )}
                    {first && !onlyDetails(f) && (
                      <a className="btn-ghost btn-sm border border-line" href={`/app/woche?d=${toISODate(first, timeZone)}`}>
                        {t('Nachtragen')}
                      </a>
                    )}
                    {running && (
                      <button className="btn-ghost btn-sm border border-line text-red-700" onClick={() => discardClock(running)} disabled={busy}>
                        {t('Uhr verwerfen')}
                      </button>
                    )}
                    <button className="btn-ghost btn-sm text-red-700" onClick={() => (onlyDetails(f) || confirm(t('Nicht übertragene Stempelungen verwerfen? Sie werden dann nicht gebucht.'))) && deviceQueue().discard(userId, f.id)} disabled={busy}>
                      {running ? t('Eintrag verwerfen') : t('Verwerfen')}
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </>
  );
}

/** On the login page: tells people that nothing is lost. */
export function QueueLoginHint() {
  const t = useT();
  const n = useQueue().pending.length;
  if (!n) return null;
  return (
    <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4" data-testid="queue-login-hint">
      {n === 1 ? t('{waiting} auf diesem Gerät. Sie wird übertragen, sobald sich dieselbe Person wieder anmeldet.', { waiting: count(n, t) }) : t('{waiting} auf diesem Gerät. Sie werden übertragen, sobald sich dieselbe Person wieder anmeldet.', { waiting: count(n, t) })}
    </p>
  );
}
