'use client';
import { useEffect, useRef, useState } from 'react';
import { useT } from '@/i18n/client';

const KEY = 'fairhours:account';
const read = () => {
  try {
    return window.localStorage.getItem(KEY);
  } catch {
    return null; // blocked by the browser
  }
};
const write = (account: string) => {
  try {
    window.localStorage.setItem(KEY, account);
  } catch {
    // blocked or full: other windows are not told
  }
};

/**
 * A browser has one session. When another window changes the company, this one still shows the old one, and what is
 * entered here would land in the new one. Windows notice through the storage they share; which of them is out of date
 * only the server knows, because a page of the old company may arrive after the change.
 */
export function AccountGuard({ account, firm }: { account: string; firm: string }) {
  const t = useT();
  const [now, setNow] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let gone = false;
    const check = async () => {
      const known = read();
      if (known === account) return setNow(null);
      if (!known) return write(account);
      const res = await fetch('/api/auth/switch', { cache: 'no-store' }).catch(() => null);
      const active = res?.ok ? ((await res.json().catch(() => null)) as { account: string; firm: string } | null) : null;
      if (gone || !active) return; // offline or signed out: nothing can be entered here either
      if (active.account === account) write(account);
      setNow(active.account === account ? null : active.firm);
    };
    const visible = () => document.visibilityState === 'visible' && check();
    check();
    window.addEventListener('storage', check);
    window.addEventListener('pageshow', check);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', visible);
    return () => {
      gone = true;
      window.removeEventListener('storage', check);
      window.removeEventListener('pageshow', check);
      window.removeEventListener('online', check);
      document.removeEventListener('visibilitychange', visible);
    };
  }, [account]);
  useEffect(() => {
    if (now !== null && !dialog.current?.open) dialog.current?.showModal();
  }, [now]);
  if (now === null) return null;
  return (
    // modal: nothing behind it can be reached, also not by keyboard; closing it by key opens it again
    <dialog ref={dialog} role="alertdialog" aria-labelledby="guard-title" aria-describedby="guard-text" onCancel={(e) => e.preventDefault()} onClose={() => dialog.current?.showModal()} className="card p-5 max-w-sm w-[calc(100%-2rem)] backdrop:bg-black/50 no-print">
      <h2 id="guard-title" className="font-semibold [overflow-wrap:anywhere]">
        {t('Du bist jetzt bei {firm} angemeldet', { firm: now })}
      </h2>
      <p id="guard-text" className="text-sm text-muted mt-1 mb-4">
        {t('Dieses Fenster zeigt noch {firm}. Damit nichts in der falschen Firma landet, lade es bitte neu.', { firm })}
      </p>
      <button className="btn-primary w-full" onClick={() => window.location.assign('/')}>
        {t('Neu laden')}
      </button>
    </dialog>
  );
}
