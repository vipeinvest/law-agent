'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Spinner } from './ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { CORRECTION_LABELS } from '@/lib/format';

/** A request as the pages show it. */
export interface CorrectionView {
  id: string;
  /** Days it is about, to mark them in the list of days. */
  days: Array<{ from: string; to: string }>;
  targetId: string | null;
  text: string;
  reason: string;
  status: 'open' | 'applied' | 'rejected' | 'withdrawn';
  answer: string | null;
  /** "von Nina Hofer am 3.12.2026" */
  asked: string;
  mine: boolean;
}

const TONES = { open: 'amber', applied: 'green', rejected: 'red', withdrawn: 'gray' } as const;

export function CorrectionList({ items }: { items: CorrectionView[] }) {
  const t = useT();
  return (
    <ul className="divide-y divide-line text-sm" data-testid="corrections">
      {items.map((c) => (
        <li key={c.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <div className="min-w-0">
            <div className="font-medium break-words">{c.text}</div>
            <div className="text-xs text-muted break-words">
              {t.msg(c.reason)} · {c.asked}
            </div>
            {c.answer && <div className="text-xs mt-0.5 break-words">{t('Antwort: {text}', { text: c.answer })}</div>}
          </div>
          <div className="flex items-center gap-2 ml-auto">
            <Badge tone={TONES[c.status]}>{t(CORRECTION_LABELS[c.status])}</Badge>
            {c.status === 'open' && c.mine && <Withdraw id={c.id} />}
          </div>
        </li>
      ))}
    </ul>
  );
}

function Withdraw({ id }: { id: string }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function withdraw() {
    if (!confirm(t('Korrekturantrag zurückziehen?'))) return;
    setBusy(true);
    setErr(null);
    const res = await fetch(`/api/corrections/${id}`, { method: 'DELETE' }).catch(() => null);
    setBusy(false);
    if (!res?.ok) return setErr(t.msg((await res?.json().catch(() => null))?.error || tk('Keine Verbindung.')));
    router.refresh();
  }
  return (
    <span className="inline-flex items-center gap-2">
      {err && <span className="text-xs text-red-700">{err}</span>}
      <button className="btn-ghost btn-sm" disabled={busy} onClick={withdraw}>
        {busy ? <Spinner /> : t('Zurückziehen')}
      </button>
    </span>
  );
}

/** Sends a request; the answer is the message to show (in German, see `t.msg`), or null when it worked. */
export async function sendCorrection(body: Record<string, unknown>): Promise<string | null> {
  const res = await fetch('/api/corrections', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  if (!res) return tk('Nicht gesendet: Keine Verbindung.');
  return res.ok ? null : (await res.json().catch(() => ({}))).error || tk('Senden fehlgeschlagen.');
}
