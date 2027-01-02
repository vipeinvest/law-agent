'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { whereOf } from '@/domain/places';
import { fmtDateLong, placeText } from '@/lib/format';
import type { SwapQuestion, SwapShift, SwapState } from '@/lib/swaps';
import { whileOpen } from '@/components/after-trial';

const DONE = {
  agreed: tk('Danke! Jetzt entscheidet noch eure Führungskraft. Bis dahin bleibt jede Schicht, wo sie ist.'),
  done: tk('Getauscht. Die neue Schicht steht in deinem Dienstplan.'),
  declined: tk('Du hast abgesagt. Danke für die Antwort.'),
  gone: tk('Dieser Tausch geht nicht mehr. Welche Schichten du hast, siehst du unter „Woche“.'),
};

/** The button that was pressed is gone; whoever uses the keyboard goes on from the answer. */
const takeFocus = (el: HTMLElement | null) => el?.focus();

/** Colleagues who would like to exchange a shift with this person. */
function SwapQuestionsOpen({ questions }: { questions: SwapQuestion[] }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, { state: SwapState; error?: string }>>({});
  async function answer(id: string, yes: boolean) {
    setBusy(id + yes);
    const r = await fetch(`/api/shift-swaps/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ yes }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(null);
    setAnswers({ ...answers, [id]: r?.ok ? { state: d.state } : { state: 'open', error: t.msg(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')) } });
    if (r?.ok) router.refresh();
  }
  // an answered one is not in the next list any more, but its confirmation stays
  const [seen] = useState(() => new Map<string, SwapQuestion>());
  for (const q of questions) seen.set(q.id, q);
  const shown = Array.from(seen.values()).filter((q) => questions.includes(q) || answers[q.id]);
  if (!shown.length) return null;
  const line = (label: string, x: SwapShift) => (
    <div>
      <span className="text-muted">{label}</span>{' '}
      <span className="font-medium tabular-nums">
        {fmtDateLong(x.date, t)}, {x.start}–{x.end}
      </span>{' '}
      <span className="text-muted">· {whereOf(x.location, x.project, (l) => placeText(l, t))}</span>
    </div>
  );
  return (
    <Card title={t('Schicht tauschen?')}>
      <ul className="divide-y divide-line">
        {shown.map((q) => {
          const state = answers[q.id] && answers[q.id].state !== 'open' ? answers[q.id].state : q.state;
          const error = answers[q.id]?.error;
          return (
            <li key={q.id} className="py-3 first:pt-0 last:pb-0 space-y-2 text-sm" data-testid="swap-question">
              <p>{t('{name} möchte mit dir tauschen.', { name: q.name })}</p>
              {line(t('Du gibst ab:'), q.give)}
              {line(t('Du bekommst:'), q.get)}
              {state === 'open' ? (
                <div className="flex gap-2">
                  <button className="btn-primary flex-1 sm:flex-none" onClick={() => answer(q.id, true)} disabled={busy !== null}>
                    {busy === `${q.id}true` ? <Spinner /> : t('Ja, tauschen')}
                  </button>
                  <button className="btn-ghost border border-line" onClick={() => answer(q.id, false)} disabled={busy !== null}>
                    {busy === `${q.id}false` ? <Spinner /> : t('Nein')}
                  </button>
                </div>
              ) : (
                <p role="status" tabIndex={-1} ref={answers[q.id] ? takeFocus : undefined} className={state === 'done' || state === 'agreed' ? 'text-emerald-700' : 'text-muted'}>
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

export const SwapQuestions = whileOpen(SwapQuestionsOpen);
