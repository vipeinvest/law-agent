'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { Sheet } from '@/components/Sheet';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { whereOf } from '@/domain/places';
import { fmtDate, fmtDateLong, placeText } from '@/lib/format';
import type { SwapLine, SwapOption } from '@/lib/swaps';
import { whileOpen } from '@/components/after-trial';

const OFFLINE = tk('Keine Verbindung. Bitte nochmals versuchen.');

/** Exchanging an own shift for one of a colleague: choose it, see how it stands, take the question back. */
function SwapShiftOpen({ shiftId, label, times, lines }: { shiftId: string; /** which shift, for screen readers and as the title */ label: string; /** shown where several shifts stand together */ times?: string; lines: SwapLine[] }) {
  const t = useT();
  const router = useRouter();
  const [options, setOptions] = useState<SwapOption[] | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The choice that was refused; the reason stands there, as the list can be long. */
  const [refused, setRefused] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const start = useRef<HTMLButtonElement>(null);

  async function call(what: string, url: string, init?: RequestInit) {
    setBusy(what);
    setError(null);
    setRefused(null);
    const r = await fetch(url, init).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(null);
    if (!r?.ok) setError(t.msg(d?.error || OFFLINE));
    return r?.ok ? d : null;
  }
  async function choose() {
    setNote(null);
    setOptions(null);
    setOpen(true);
    const d = await call('list', `/api/shift-swaps?shift=${shiftId}`);
    if (d) setOptions(d.options);
  }
  async function ask(o: SwapOption) {
    const d = await call(o.id, '/api/shift-swaps', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ give: shiftId, take: o.id }) });
    if (!d) return setRefused(o.id);
    setOpen(false);
    setNote(d.told ? null : t('Die E-Mail an {name} ist nicht hinausgegangen. Die Frage steht aber in der App.', { name: d.name }));
    router.refresh();
  }
  async function end(id: string) {
    if (!(await call(id, `/api/shift-swaps/${id}`, { method: 'DELETE' }))) return;
    start.current?.focus(); // the button that was pressed goes away
    router.refresh();
  }
  const day = (x: { date: string; start: string; end: string }) => `${fmtDate(x.date, { weekday: true, year: false }, t)} ${x.start}–${x.end}`;
  const days = Array.from(new Set((options ?? []).map((o) => o.date)));

  return (
    <div className={lines.length || note || (error && !open) ? 'w-full space-y-1 text-xs text-ink' : 'text-xs text-ink'} data-testid="swap">
      {lines.map((l) => (
        <div key={l.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1" role="status">
          <span className="min-w-0 flex-1">
            {times && `${times}: `}
            {l.state === 'open' ? t('Tausch angefragt: {name}, {shift}. Noch keine Antwort.', { name: l.name, shift: day(l.get) }) : t('Tausch mit {name}, {shift}: Ihr seid euch einig, eure Führungskraft entscheidet.', { name: l.name, shift: day(l.get) })}
          </span>
          <button className="btn-secondary btn-sm shrink-0 bg-white border border-line" onClick={() => end(l.id)} disabled={busy !== null} aria-label={`${t('Zurückziehen')}: ${l.name}, ${day(l.get)}`}>
            {busy === l.id ? <Spinner /> : t('Zurückziehen')}
          </button>
        </div>
      ))}
      {note && <p className="text-amber-800" role="status">{note}</p>}
      {error && !open && <p className="text-red-700" role="alert">{error}</p>}
      <button ref={start} className="underline underline-offset-2 py-2 -my-1 font-medium" onClick={choose} aria-label={`${t('Schicht tauschen')}: ${label}`}>
        {t('Schicht tauschen')}
        {times && ` (${times})`}
      </button>
      {open && (
        <Sheet title={t('Schicht tauschen')} subtitle={label} onClose={() => setOpen(false)}>
          <p className="text-sm text-muted mb-3">{t('Welche Schicht möchtest du dafür? Die Person bekommt eine E-Mail und entscheidet frei. Bis alles geklärt ist, bleibt jede Schicht, wo sie ist.')}</p>
          {error && !refused && (
            <p role="alert" className="text-sm text-red-700 mb-3">
              {error}
            </p>
          )}
          {!options ? (
            busy && <Spinner />
          ) : !options.length ? (
            <p className="text-sm">{t('Im Moment gibt es keine Schicht, die du dafür bekommen könntest. Du kannst die Schicht stattdessen abgeben.')}</p>
          ) : (
            <div className="space-y-3">
              {days.map((d) => (
                <section key={d}>
                  <h3 className="text-sm font-medium first-letter:uppercase">{fmtDateLong(d, t)}</h3>
                  <ul className="divide-y divide-line">
                    {options.filter((o) => o.date === d).map((o) => (
                      <li key={o.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm" data-testid="swap-option">
                        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                          <span className="tabular-nums font-medium">
                            {o.start}–{o.end}
                          </span>{' '}
                          {o.name} <span className="text-muted">· {whereOf(o.location, o.project, (l) => placeText(l, t))}</span>
                        </span>
                        <button className="btn-secondary btn-sm shrink-0" onClick={() => ask(o)} disabled={busy !== null} aria-label={`${o.name}, ${day(o)}: ${t('Fragen')}`}>
                          {busy === o.id ? <Spinner /> : t('Fragen')}
                        </button>
                        {refused === o.id && error && (
                          <p role="alert" className="w-full text-red-700">
                            {error}
                          </p>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          )}
        </Sheet>
      )}
    </div>
  );
}

export const SwapShift = whileOpen(SwapShiftOpen);
