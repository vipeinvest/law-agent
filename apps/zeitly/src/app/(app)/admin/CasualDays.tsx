'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { whileOpen } from '@/components/after-trial';
import { Card, Spinner } from '@/components/ui';
import type { CasualDay } from '@/lib/casual';
import { fmtDate } from '@/lib/format';

type Days = Array<{ userId: string; date: string }>;
const keyOf = (d: { userId: string; date: string }) => `${d.userId} ${d.date}`;
const day = (date: string) => fmtDate(date, { weekday: true, year: false });
const people = (n: number) => (n === 1 ? '1 Person' : `${n} Personen`);

/** Days of people hired by the day that still have to be registered with the health insurance, or taken back. */
export const CasualDays = whileOpen(CasualDaysOpen);
function CasualDaysOpen({ days }: { days: CasualDay[] }) {
  const router = useRouter();
  const [without, setWithout] = useState<string[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string; undo?: Days } | null>(null);
  if (!days.length && !msg) return null;
  const open = days.filter((d) => d.state !== 'cancel');
  const gone = days.filter((d) => d.state === 'cancel');

  async function tell(action: 'done' | 'undo', which: Days, key: string, text: string, undo?: Days) {
    setBusy(key);
    setMsg(null);
    const body = JSON.stringify({ action, days: which.map(({ userId, date }) => ({ userId, date })) });
    const r = await fetch('/api/admin/casual', { method: 'POST', headers: { 'content-type': 'application/json' }, body }).catch(() => null);
    setBusy(null);
    setMsg(r?.ok ? { ok: true, text, undo } : { ok: false, text: r ? (await r.json().catch(() => ({}))).error || 'Fehler' : 'Keine Verbindung. Bitte nochmals versuchen.' });
    router.refresh();
  }
  return (
    <Card title="Bei der ÖGK anmelden" className="mb-4">
      {msg && (
        <p role="status" className={`text-sm rounded-lg px-3 py-2 mb-2 ${msg.ok ? 'bg-emerald-50 text-emerald-800' : 'bg-red-50 text-red-800'}`}>
          {msg.text}{' '}
          {msg.undo && (
            <button type="button" className="underline" onClick={() => tell('undo', msg.undo!, 'undo', 'Zurückgenommen.')} disabled={busy !== null}>
              Rückgängig
            </button>
          )}
        </p>
      )}
      <ul className="divide-y divide-line text-sm" data-testid="casual">
        {[...new Set(open.map((d) => d.date))].map((date) => {
          const all = open.filter((d) => d.date === date);
          const chosen = all.filter((d) => !without.includes(keyOf(d)));
          return (
            <li key={date} className="py-3 flex flex-wrap items-end justify-between gap-3">
              <fieldset className="min-w-0">
                <legend className="font-medium mb-1">{day(date)}</legend>
                {all.map((d) => (
                  <label key={d.userId} className="flex items-start gap-2 py-1">
                    <input type="checkbox" className="mt-1" checked={chosen.includes(d)} onChange={(e) => setWithout(e.target.checked ? without.filter((k) => k !== keyOf(d)) : [...without, keyOf(d)])} />
                    <span className="min-w-0 break-words">
                      {d.name} {d.state === 'late' ? <span className="text-red-700">· hat schon gearbeitet{d.start && `, ab ${d.start}`}</span> : <span className="text-muted">· ab {d.start}</span>}
                    </span>
                  </label>
                ))}
              </fieldset>
              <button className="btn-secondary btn-sm" disabled={busy !== null || !chosen.length} onClick={() => tell('done', chosen, date, `${people(chosen.length)} für ${day(date)} als angemeldet vermerkt.`, chosen)} aria-label={`${day(date)}: ${people(chosen.length)} angemeldet`}>
                {busy === date ? <Spinner /> : all.length === 1 ? 'Angemeldet' : `${chosen.length} angemeldet`}
              </button>
            </li>
          );
        })}
        {gone.map((d) => (
          <li key={keyOf(d)} className="py-3 flex flex-wrap items-center justify-between gap-3">
            <span className="min-w-0 break-words">
              <span className="font-medium">{day(d.date)}</span> {d.name} <span className="text-red-700">· angemeldet, aber ohne Schicht und Zeiten: stornieren</span>
            </span>
            <button className="btn-secondary btn-sm" disabled={busy !== null} onClick={() => tell('undo', [d], keyOf(d), `Storno für ${d.name} am ${day(d.date)} vermerkt.`)} aria-label={`${day(d.date)}, ${d.name}: storniert`}>
              {busy === keyOf(d) ? <Spinner /> : 'Storniert'}
            </button>
          </li>
        ))}
      </ul>
      {days.length > 0 && <p className="text-xs text-muted mt-2">Bei fallweise Beschäftigten ist jeder Tag vor Arbeitsbeginn anzumelden (§ 33 ASVG). Das geht über ELDA, Fairhours meldet nicht selbst. Hier steht, was für die nächsten zwei Wochen noch fehlt.</p>}
    </Card>
  );
}
