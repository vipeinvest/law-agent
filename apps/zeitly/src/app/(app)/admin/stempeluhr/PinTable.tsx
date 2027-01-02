'use client';
import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { PinSlips, tabletCall, type Pin } from '@/components/TabletPins';
import { useAfterTrial } from '@/components/after-trial';

interface Row {
  id: string;
  name: string;
  hasEmail: boolean;
  since: string | null;
}

/** The most that the server takes in one request. */
const AT_ONCE = 200;

export function PinTable({ people }: { people: Row[] }) {
  const router = useRouter();
  const over = useAfterTrial();
  // who has no address can only clock here
  const [picked, setPicked] = useState(() => new Set(people.filter((p) => !p.since && !p.hasEmail).map((p) => p.id)));
  const [pins, setPins] = useState<Pin[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const chosen = people.filter((p) => !p.since && picked.has(p.id));

  async function give(ids: string[]) {
    setBusy(true);
    setError(null);
    const done: Pin[] = [];
    let failed: string | null = null;
    for (let i = 0; i < ids.length && !failed; i += AT_ONCE) {
      const d = await tabletCall<{ pins: Pin[] }>('POST', '/api/pins', { userIds: ids.slice(i, i + AT_ONCE) });
      if ('error' in d) failed = d.error;
      else done.push(...d.pins);
    }
    setBusy(false);
    setError(failed && done.length ? `Nicht alle PINs wurden vergeben: ${failed}` : failed);
    if (!done.length) return;
    setPins(done);
    router.refresh();
  }
  async function remove(userId: string) {
    setBusy(true);
    setError(null);
    const d = await tabletCall('DELETE', '/api/pins', { userId });
    setBusy(false);
    if (typeof d === 'object' && d && 'error' in d) return setError(String(d.error));
    router.refresh();
  }
  const toggle = (id: string) => setPicked((s) => new Set(s.has(id) ? [...s].filter((x) => x !== id) : [...s, id]));

  if (pins)
    return (
      <>
        {error && (
          <p role="alert" className="text-sm text-red-700 mb-3 print:hidden">
            {error}
          </p>
        )}
        <PinSlips pins={pins} onClose={() => setPins(null)} />
      </>
    );
  if (!people.length) return <p className="text-sm text-muted">Noch niemand verwendet die Stempeluhr. Lege zuerst Personen unter „Mitarbeiter“ an.</p>;
  return (
    <div className="text-sm">
      <p className="text-muted mb-3">Auf dem Tablet stehen nur Personen mit PIN. Wer eine E-Mail-Adresse hat, kann weiterhin auch am Handy stempeln. Personen mit der Erfassungsart „Nur Dauer“ stehen hier nicht.</p>
      <ul className="divide-y divide-line">
        {people.map((p) => (
          <li key={p.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
            {p.since ? (
              <span className="min-w-0">
                <Link href={`/admin/mitarbeiter/${p.id}`} className="font-medium hover:underline">
                  {p.name}
                </Link>
                <span className="block text-xs text-muted">PIN vom {p.since}</span>
              </span>
            ) : (
              <label className="flex items-center gap-3 min-h-[2.75rem] flex-1">
                <input type="checkbox" checked={picked.has(p.id)} onChange={() => toggle(p.id)} disabled={over} />
                <span>
                  <span className="font-medium">{p.name}</span>
                  <span className="block text-xs text-muted">{p.hasEmail ? 'noch keine PIN' : 'ohne E-Mail, noch keine PIN'}</span>
                </span>
              </label>
            )}
            {p.since && (
              <span className="flex gap-2">
                {!over && (
                  <button className="btn-ghost btn-sm border border-line" disabled={busy} onClick={() => confirm(`Neue PIN für ${p.name}? Die bisherige gilt dann nicht mehr.`) && give([p.id])}>
                    Neue PIN
                  </button>
                )}
                <button className="btn-ghost btn-sm border border-line" disabled={busy} aria-label={`PIN von ${p.name} entfernen`} onClick={() => confirm(`PIN von ${p.name} entfernen? Die Person steht dann nicht mehr auf dem Tablet.`) && remove(p.id)}>
                  Entfernen
                </button>
              </span>
            )}
          </li>
        ))}
      </ul>
      {!over && people.some((p) => !p.since) && (
        <button className="btn-primary mt-4" disabled={busy || !chosen.length} onClick={() => give(chosen.map((p) => p.id))}>
          {busy ? <Spinner /> : chosen.length === 1 ? '1 PIN vergeben' : `${chosen.length} PINs vergeben`}
        </button>
      )}
      {error && (
        <p role="alert" className="text-red-700 mt-3">
          {error}
        </p>
      )}
    </div>
  );
}
