'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Printer } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { useAfterTrial } from '@/components/after-trial';

export interface Pin {
  userId: string;
  name: string;
  pin: string;
}

async function call<T>(method: 'POST' | 'PATCH' | 'DELETE', url: string, body: object): Promise<T | { error: string }> {
  const res = await fetch(url, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const d = await res?.json().catch(() => null);
  if (res?.ok && d) return d;
  return { error: d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.') };
}
export const tabletCall = call;

/** The new PINs, one slip per person to print and hand out. They are not stored in a readable form. */
export function PinSlips({ pins, onClose }: { pins: Pin[]; onClose: () => void }) {
  const t = useT();
  return (
    <div data-print data-testid="pin-slips">
      <p className="text-sm mb-3 print:hidden" role="status">
        {pins.length === 1 ? t('Diese PIN wird nur jetzt angezeigt. Bitte notieren oder drucken und persönlich übergeben.') : 'Diese PINs werden nur jetzt angezeigt. Bitte notieren oder drucken und persönlich übergeben.'}
      </p>
      <ul className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 print:grid-cols-2">
        {pins.map((p) => (
          <li key={p.userId} className="border border-dashed border-gray-400 rounded-lg p-3 break-inside-avoid">
            <div className="font-semibold [overflow-wrap:anywhere]">{p.name}</div>
            <div className="text-3xl font-bold tabular-nums tracking-[0.2em] my-1">{p.pin}</div>
            <div className="text-xs text-muted">{t('Am Tablet deinen Namen antippen und die PIN eingeben. Bitte nicht weitergeben.')}</div>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2 mt-4 print:hidden">
        <button className="btn-secondary btn-sm" onClick={() => window.print()}>
          <Printer className="w-4 h-4" /> {t('Drucken')}
        </button>
        <button className="btn-ghost btn-sm border border-line" onClick={onClose}>
          {t('Fertig')}
        </button>
      </div>
    </div>
  );
}

/** PIN of one person: set, replace, remove. */
export function PinControl({ userId, since, own }: { userId: string; since: string | null; own?: boolean }) {
  const t = useT();
  const router = useRouter();
  const over = useAfterTrial();
  const [busy, setBusy] = useState(false);
  const [pins, setPins] = useState<Pin[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  async function run(method: 'POST' | 'PATCH' | 'DELETE') {
    if (method === 'POST' && since && !confirm(t('Neue PIN vergeben? Die bisherige gilt dann nicht mehr.'))) return;
    if (method === 'DELETE' && !confirm(own ? t('PIN entfernen? Du kannst dann nicht mehr am Tablet stempeln.') : 'PIN entfernen? Die Person kann dann nicht mehr am Tablet stempeln.')) return;
    setBusy(true);
    setError(null);
    const d = await call<{ pins?: Pin[] }>(method, '/api/pins', method === 'POST' ? { userIds: [userId] } : { userId });
    setBusy(false);
    if ('error' in d) return setError(t.msg(d.error));
    setPins(d.pins ?? null);
    router.refresh();
  }
  if (pins) return <PinSlips pins={pins} onClose={() => setPins(null)} />;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 text-sm">
      <span>{since ? t('PIN vergeben am {date}.', { date: since }) : own ? t('Du hast noch keine PIN für das Tablet.') : 'Noch keine PIN. Ohne PIN steht die Person nicht auf dem Tablet.'}</span>
      <span className="flex gap-2">
        {!over && (
          <button className="btn-secondary btn-sm" onClick={() => run('POST')} disabled={busy}>
            {busy ? <Spinner /> : since ? t('Neue PIN') : t('PIN vergeben')}
          </button>
        )}
        {since && (
          <button className="btn-ghost btn-sm border border-line" onClick={() => run('DELETE')} disabled={busy}>
            {t('Entfernen')}
          </button>
        )}
      </span>
      {error && (
        <p role="alert" className="basis-full text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
