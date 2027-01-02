'use client';
import { useState, type ReactNode } from 'react';
import { useT } from '@/i18n/client';
import { forget } from '@/lib/tab-memory';

/** Says so when signing out did not work: on a shared phone the next person would otherwise go on as this one. */
export function Logout({ className, button, children }: { className?: string; button: string; children: ReactNode }) {
  const t = useT();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <form
      action="/api/auth/logout"
      method="post"
      className={className}
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        const ok = await fetch('/api/auth/logout', { method: 'POST', redirect: 'manual' }).then((r) => r.ok || r.type === 'opaqueredirect', () => false);
        if (ok) {
          forget('list'); // the next one at this tab may be somebody of another company
          return window.location.assign('/login');
        }
        setBusy(false);
        setFailed(true);
      }}
    >
      <button className={button} disabled={busy}>{children}</button>
      {failed && <p role="alert" className="text-xs text-red-700 mt-1 px-2">{t('Du bist noch angemeldet: Der Server antwortet gerade nicht. Versuch es gleich noch einmal.')}</p>}
    </form>
  );
}
