'use client';
import { useState } from 'react';
import clsx from 'clsx';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Card, Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';
import { fmtDateTime } from '@/lib/format';
import type { Notice } from '@/lib/notices';

/** Splits a text into plain parts and web addresses (every second one), without the punctuation around them. */
export function linkParts(body: string): string[] {
  return body.split(/(https?:\/\/[^\s<>"„“”‚‘’«»‹›]+)/i).flatMap((part, i, all) => {
    if (!(i % 2)) return i ? [] : [part];
    let url = part.replace(/[.,;:!?]+$/, '');
    while (/[)\]]$/.test(url) && url.split(/[([]/).length < url.split(/[)\]]/).length) url = url.slice(0, -1).replace(/[.,;:!?]+$/, '');
    return [url, part.slice(url.length) + (all[i + 1] ?? '')];
  });
}
/** What somebody wrote, with its line breaks and working links. */
export function NoticeText({ body, short }: { body: string; short?: boolean }) {
  return (
    <p className={clsx('whitespace-pre-line [overflow-wrap:anywhere] max-w-prose', short && 'line-clamp-5')}>
      {linkParts(body).map((part, i) =>
        i % 2 ? (
          <a key={i} href={part} target="_blank" rel="noopener noreferrer" className="underline">
            {part}
          </a>
        ) : (
          part
        ),
      )}
    </p>
  );
}

/** On a page with other things a long text is folded; it is confirmed only when it was opened. */
export function NoticeItem({ n, timeZone, fold }: { n: Notice; timeZone: string; fold?: boolean }) {
  const t = useT();
  const router = useRouter();
  const [short, setShort] = useState(!!fold && (n.body.length > 300 || n.body.split('\n').length > 5));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function read() {
    setBusy(true);
    setError(null);
    const r = await fetch('/api/notices/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: n.id }) }).catch(() => null);
    const d = await r?.json().catch(() => null);
    setBusy(false);
    if (!r?.ok) return setError(t.msg(d?.error || tk('Keine Verbindung. Bitte nochmals versuchen.')));
    navigator.serviceWorker?.controller?.postMessage('renew-start-page');
    router.refresh();
  }
  return (
    <li className="py-3 first:pt-0 last:pb-0 space-y-2 text-sm" data-testid="notice">
      <div>
        <h3 className="font-semibold text-base [overflow-wrap:anywhere]">{n.title}</h3>
        <p className="text-muted">
          {n.from && `${n.from}, `}
          {fmtDateTime(n.createdAt, timeZone)}
        </p>
      </div>
      <NoticeText body={n.body} short={short} />
      {short ? (
        <button className="btn-ghost btn-sm border border-line" onClick={() => setShort(false)} aria-label={t('Ganz lesen: {title}', { title: n.title })}>
          {t('Ganz lesen')}
        </button>
      ) : n.readAt ? (
        <p className="text-muted">{t('Gelesen am {date}', { date: fmtDateTime(n.readAt, timeZone) })}</p>
      ) : (
        <button className="btn-primary btn-sm" onClick={read} disabled={busy} aria-label={t('Gelesen: {title}', { title: n.title })}>
          {busy ? <Spinner /> : t('Gelesen')}
        </button>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </li>
  );
}

/** Unread notices on the first page somebody opens. */
export function NewNotices({ notices, timeZone, className }: { notices: Notice[]; timeZone: string; className?: string }) {
  const t = useT();
  if (!notices.length) return null;
  const rest = notices.length - 2;
  return (
    <Card title={notices.length === 1 ? t('Neue Mitteilung') : t('Neue Mitteilungen')} className={className}>
      <ul className="divide-y divide-line">
        {notices.slice(0, 2).map((n) => (
          <NoticeItem key={n.id} n={n} timeZone={timeZone} fold />
        ))}
      </ul>
      {rest > 0 && (
        <Link href="/app/mitteilungen" className="btn-ghost btn-sm mt-3 border border-line">
          {rest === 1 ? t('Eine weitere ansehen') : t('{n} weitere ansehen', { n: rest })}
        </Link>
      )}
    </Card>
  );
}
