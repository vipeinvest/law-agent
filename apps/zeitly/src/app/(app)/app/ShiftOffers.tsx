'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { whereOf } from '@/domain/places';
import { fmtDateLong, placeText } from '@/lib/format';
import type { OfferView } from '@/lib/replacement';
import { whileOpen } from '@/components/after-trial';

const DONE = { accepted: tk('Du übernimmst diese Schicht. Sie steht in deinem Dienstplan.'), declined: tk('Du hast abgesagt. Danke für die Antwort.'), gone: tk('Diese Schicht ist schon vergeben oder wurde geändert. Danke, dass du geschaut hast.') };

/** Shifts the person is asked to take over. */
function ShiftOffersOpen({ offers }: { offers: OfferView[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, { state: OfferView['state']; error?: string }>>({});
  async function answer(id: string, yes: boolean) {
    setBusy(id + yes);
    const r = await fetch(`/api/shift-offers/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ yes }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(null);
    setAnswers({ ...answers, [id]: r?.ok ? { state: yes ? 'accepted' : 'declined' } : d?.details?.gone ? { state: 'gone' } : { state: 'open', error: t.msg(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')) } });
    if (r?.ok || d?.details?.gone) router.refresh();
  }
  // an answered one is not in the next list any more, but its confirmation stays
  const [seen] = useState(() => new Map<string, OfferView>());
  for (const o of offers) seen.set(o.id, o);
  const shown = Array.from(seen.values()).filter((o) => offers.includes(o) || answers[o.id]);
  if (!shown.length) return null;
  return (
    <Card title={t('Kannst du einspringen?')}>
      <ul className="divide-y divide-line">
        {shown.map((o) => {
          const { state, error } = answers[o.id]?.state && answers[o.id].state !== 'open' ? answers[o.id] : { state: o.state, error: answers[o.id]?.error };
          return (
            <li key={o.id} className="py-3 first:pt-0 last:pb-0 space-y-2 text-sm" data-testid="shift-offer">
              <div>
                <div className="font-medium tabular-nums">
                  {fmtDateLong(o.date, t)}, {o.start}–{o.end}
                </div>
                <div className="text-muted">
                  {whereOf(o.location, o.project, (l) => placeText(l, t))}
                  {o.breakMinutes > 0 && ` · ${t('Pause {time}', { time: t('{n} min', { n: o.breakMinutes }) })}`}
                  {o.note && ` · ${o.note}`}
                </div>
              </div>
              {state === 'open' ? (
                <>
                  <div className="flex gap-2">
                    <button className="btn-primary flex-1 sm:flex-none" onClick={() => answer(o.id, true)} disabled={busy !== null}>
                      {busy === `${o.id}true` ? <Spinner /> : t('Ja, ich übernehme')}
                    </button>
                    <button className="btn-ghost border border-line" onClick={() => answer(o.id, false)} disabled={busy !== null}>
                      {busy === `${o.id}false` ? <Spinner /> : t('Nein')}
                    </button>
                  </div>
                  <p className="text-xs text-muted">{t('Wer zuerst zusagt, bekommt die Schicht.')}</p>
                </>
              ) : (
                <p role="status" className={state === 'accepted' ? 'text-emerald-700' : 'text-muted'}>
                  {t(DONE[state])}
                </p>
              )}
              {error && (
                <p role="alert" className="text-red-700">
                  {error}
                </p>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export const ShiftOffers = whileOpen(ShiftOffersOpen);
