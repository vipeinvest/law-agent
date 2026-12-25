'use client';
import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CalendarPlus, Copy } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { tabletCall as call } from '@/components/TabletPins';
import { useT } from '@/i18n/client';

/** Puts the own shifts into the calendar of the phone, by an address that only this person has. */
export function CalendarLink({ since, used }: { since: string | null; used: string | null }) {
  const t = useT();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  async function run(method: 'POST' | 'DELETE') {
    if (since && !confirm(method === 'POST' ? t('Neuen Link erstellen? Der bisherige gilt dann nicht mehr.') : t('Link sperren? Dein Kalender bekommt dann keine Schichten mehr.'))) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    const d = await call<{ url?: string }>(method, '/api/me/calendar', {});
    setBusy(false);
    if ('error' in d) {
      router.refresh(); // when only the answer got lost, there is a new link already
      return setError(t.msg(d.error));
    }
    setUrl(d.url ?? null);
    router.refresh();
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(url!);
      setCopied(true);
    } catch {
      field.current?.select(); // not allowed here: ready to be copied by hand
    }
  }
  return (
    <div className="text-sm space-y-3" data-testid="calendar-link">
      <p className="text-muted">{t('Deine veröffentlichten Schichten erscheinen im Kalender deines Handys, Änderungen kommen von selbst nach. Je nach Kalender dauert das bis zu einem Tag. Was gilt, steht hier in der App.')}</p>
      {url ? (
        <>
          {/* Android has no app for such addresses, there the link is copied */}
          {!/Android/i.test(navigator.userAgent) && (
            <a className="btn-primary w-full" href={url.replace(/^https?:/, 'webcal:')}>
              <CalendarPlus className="w-5 h-5" /> {t('Im Kalender abonnieren')}
            </a>
          )}
          <div className="flex gap-2">
            <input ref={field} className="input flex-1 min-w-0" readOnly value={url} aria-label={t('Link zum Kalender')} onFocus={(e) => e.target.select()} />
            <button
              className="btn-secondary"
              onClick={copy}
            >
              <Copy className="w-4 h-4" /> <span role="status">{copied ? t('Kopiert') : t('Kopieren')}</span>
            </button>
          </div>
          <p>{t('Google Kalender: Link kopieren und am Computer unter „Weitere Kalender“, „Per URL“ einfügen.')}</p>
          <p>{t('Der Link wird nur jetzt angezeigt. Wer ihn hat, sieht deine Schichten, gib ihn also nicht weiter.')}</p>
        </>
      ) : (
        <>
          {since && <p>{used ? t('Link erstellt am {date}, zuletzt abgerufen am {used}.', { date: since, used }) : t('Link erstellt am {date}, noch nicht abgerufen.', { date: since })}</p>}
          <div className="flex flex-wrap gap-2">
            <button className="btn-secondary btn-sm" onClick={() => run('POST')} disabled={busy}>
              {busy ? <Spinner /> : since ? t('Neuer Link') : t('Link erstellen')}
            </button>
            {since && (
              <button className="btn-ghost btn-sm border border-line" onClick={() => run('DELETE')} disabled={busy}>
                {t('Link sperren')}
              </button>
            )}
          </div>
        </>
      )}
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
