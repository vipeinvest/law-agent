'use client';
import { useState, useSyncExternalStore } from 'react';
import { useRouter } from 'next/navigation';
import { CloudOff, RotateCcw, TriangleAlert } from 'lucide-react';
import { deviceQueue, EMPTY_SNAPSHOT, type QueueItem, type QueueSnapshot, type WaitReason } from '@/lib/offline-queue';
import { toISODate } from '@/domain/time';
import { fmtDate, fmtTime } from '@/lib/format';

const subscribe = (l: () => void) => deviceQueue().subscribe(l);

/** Queue of this device; empty while rendering on the server. */
export function useQueue(): QueueSnapshot {
  return useSyncExternalStore(subscribe, () => deviceQueue().snapshot(), () => EMPTY_SNAPSHOT);
}

const ACTION_LABELS: Record<string, string> = { start: 'Start', stop: 'Stopp', break_start: 'Pause', break_end: 'Weiter', update: 'Änderung (Ort, Projekt oder Notiz)' };
const count = (n: number) => (n === 1 ? '1 Stempelung wartet' : `${n} Stempelungen warten`);

function reasonText(reason: WaitReason | null, n: number): string {
  if (reason === 'login') return `${count(n)}. Bitte melde dich an, dann ${n === 1 ? 'wird sie' : 'werden sie'} übertragen.`;
  if (reason === 'other_user') return `${count(n)}. Auf diesem Gerät ist gerade ein anderes Konto angemeldet. Bitte melde dich mit deinem Konto an.`;
  if (reason === 'server') return `${count(n)}. Der Server antwortet gerade nicht, wir versuchen es weiter.`;
  return `${count(n)} auf Übertragung, sobald du wieder online bist.`;
}

function when(item: QueueItem, timeZone: string): string {
  return item.body.at ? `${fmtDate(toISODate(item.body.at, timeZone), { weekday: true, year: false })} ${fmtTime(item.body.at, timeZone)}` : '';
}

/** Actions of this person that still wait or were refused. Shows nothing while all is transferred. */
export function QueuePanel({ userId, timeZone }: { userId: string; timeZone: string }) {
  const router = useRouter();
  const q = useQueue();
  const [busy, setBusy] = useState(false);
  const pending = q.pending.filter((i) => i.userId === userId);
  const failed = q.failed.filter((f) => f.userId === userId);

  async function again(id?: string) {
    setBusy(true);
    const res = id ? await deviceQueue().retry(userId, id) : await deviceQueue().flush(userId);
    setBusy(false);
    if (res.sent) router.refresh();
  }

  return (
    <>
      {pending.length > 0 && q.reason && (
        <section className="card p-4 mb-4 border-amber-300 bg-amber-50 text-sm" data-testid="queue-pending" role="status">
          <div className="flex items-start gap-3">
            <CloudOff className="w-5 h-5 shrink-0 text-amber-700" />
            <div className="min-w-0 flex-1">
              <p className="font-medium">{reasonText(q.reason, pending.length)}</p>
              <p className="text-muted tabular-nums mt-0.5">{pending.filter((i) => i.body.action !== 'update').slice(-4).map((i) => `${ACTION_LABELS[i.body.action]} ${when(i, timeZone)}`).join(' · ')}</p>
              {(q.reason === 'login' || q.reason === 'other_user') && (
                <a className="btn-primary btn-sm mt-2" href="/login?next=/app">
                  Anmelden
                </a>
              )}
              {q.reason === 'server' && (
                <button className="btn-secondary btn-sm mt-2" onClick={() => again()} disabled={busy}>
                  <RotateCcw className="w-4 h-4" /> Jetzt senden
                </button>
              )}
            </div>
          </div>
        </section>
      )}
      {failed.length > 0 && (
        <section className="card p-4 mb-4 border-red-200 text-sm" data-testid="queue-failed" role="alert">
          <h2 className="font-semibold flex items-center gap-2">
            <TriangleAlert className="w-5 h-5 shrink-0 text-red-700" /> Nicht übertragen
          </h2>
          <p className="text-muted mt-1">Diese Stempelungen sind noch nicht gebucht. Sende sie nochmals oder trag die Zeit von Hand nach und verwirf sie dann hier.</p>
          <ul className="divide-y divide-line mt-2">
            {failed.map((f) => {
              const first = f.items.find((i) => i.body.at)?.body.at;
              return (
                <li key={f.id} className="py-3 last:pb-0">
                  <ul className="tabular-nums">
                    {f.items.map((i) => (
                      <li key={i.id} data-testid="queue-failed-line">
                        <span className="font-medium">{ACTION_LABELS[i.body.action]}</span> · {when(i, timeZone)}
                      </li>
                    ))}
                  </ul>
                  <p className="text-red-700 mt-1">{f.message}</p>
                  <div className="flex flex-wrap gap-2 mt-2">
                    <button className="btn-secondary btn-sm" onClick={() => again(f.id)} disabled={busy}>
                      <RotateCcw className="w-4 h-4" /> Nochmals senden
                    </button>
                    {first && (
                      <a className="btn-ghost btn-sm border border-line" href={`/app/woche?d=${toISODate(first, timeZone)}`}>
                        Nachtragen
                      </a>
                    )}
                    <button className="btn-ghost btn-sm text-red-700" onClick={() => confirm('Diese Stempelungen verwerfen? Sie werden dann nicht gebucht.') && deviceQueue().discard(userId, f.id)} disabled={busy}>
                      Verwerfen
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
  const n = useQueue().pending.length;
  if (!n) return null;
  return (
    <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-3 mb-4" data-testid="queue-login-hint">
      {count(n)} auf diesem Gerät. {n === 1 ? 'Sie wird' : 'Sie werden'} übertragen, sobald sich dieselbe Person wieder anmeldet.
    </p>
  );
}
