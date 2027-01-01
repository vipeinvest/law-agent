'use client';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import clsx from 'clsx';
import { ArrowLeft } from 'lucide-react';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

export interface Person {
  id: string;
  name: string;
  /** works at the place of this tablet */
  here?: boolean;
}
export type PageAnswer<V> = V | { error: string; status: number } | 'offline';
/** What a page behind the clock gets: its content, a way to ask the server, and what to do with the screen around it. */
export interface PageProps<V, A> {
  person: Person;
  view: V;
  ask: (act?: A) => Promise<PageAnswer<V>>;
  onView: (v: V) => void;
  onBusy: (b: boolean) => void;
  onBack: () => void;
  onPin: (error: string) => void;
}
export type Message = { ok: boolean; text: string };

const UNSURE = tk('Keine Verbindung. Ob es angekommen ist, ist nicht sicher. Bitte gleich nochmals versuchen, doppelt gesendet wird nichts.');

export function Back({ onClick, disabled, children }: { onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <button type="button" className="btn-ghost -ml-4 mb-2 !min-h-[52px] text-lg" onClick={onClick} disabled={disabled}>
      <ArrowLeft className="w-5 h-5" /> {children}
    </button>
  );
}

/** Sends something from a page behind the clock and says what became of it. `sending` is the name it was sent under. */
export function useSend<V extends object, A>({ ask, onView, onBusy, onPin }: PageProps<V, A>) {
  const t = useT();
  const [sending, setSending] = useState<string | null>(null);
  const [msg, setMsg] = useState<Message | null>(null);
  /** The request that is about to be taken back; anything else that happens ends the question. */
  const [sure, setSure] = useState<string | null>(null);
  const gone = useRef(false);
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  /** The answer: done, refused, or not known because there was no connection. */
  async function send(name: string, act: A, done: (v: V) => string): Promise<'done' | 'refused' | 'unsure'> {
    setSending(name);
    setSure(null);
    setMsg(null);
    onBusy(true);
    const a = await ask(act);
    if (gone.current) return 'refused';
    // it may have been decided about meanwhile: show how it is now
    const fresh = a !== 'offline' && 'error' in a && a.status === 409 ? await ask() : null;
    if (gone.current) return 'refused';
    setSending(null);
    onBusy(false);
    if (a === 'offline') return (setMsg({ ok: false, text: t(UNSURE) }), 'unsure');
    if ('error' in a) {
      if (a.status === 401) window.location.reload();
      else if (a.status === 403 || a.status === 429 || a.status === 404) onPin(a.error);
      else {
        if (fresh && fresh !== 'offline' && !('error' in fresh)) onView(fresh);
        setMsg({ ok: false, text: t.msg(a.error) });
      }
      return 'refused';
    }
    onView(a);
    setMsg({ ok: true, text: done(a) });
    return 'done';
  }
  return { sending, msg, setMsg, sure, setSure, send };
}

export function MessageBox({ msg }: { msg: Message | null }) {
  if (!msg) return null;
  return (
    <p role={msg.ok ? 'status' : 'alert'} className={clsx('mt-4 text-lg rounded-lg px-4 py-3', msg.ok ? 'bg-emerald-50 text-emerald-900' : 'bg-red-50 text-red-800')}>
      {msg.text}
    </p>
  );
}

/** A second tap must not confirm what appears in the same place. */
const SURE_LOCK_MS = 1_200;

/** Takes a request back, after asking once more. */
export function Withdraw({ busy, disabled, sure, onAsk, onSure }: { busy: boolean; disabled: boolean; sure: boolean; onAsk: () => void; onSure: () => void }) {
  const t = useT();
  const [ready, setReady] = useState(false);
  useEffect(() => {
    setReady(false);
    if (!sure) return;
    const timer = window.setTimeout(() => setReady(true), SURE_LOCK_MS);
    return () => window.clearTimeout(timer);
  }, [sure]);
  return (
    <button type="button" className={clsx('!min-h-[52px]', sure ? 'btn-danger' : 'btn-secondary')} disabled={disabled || (sure && !ready)} onClick={sure ? onSure : onAsk}>
      {busy ? <Spinner /> : sure ? t('Antrag zurückziehen?') : t('Zurückziehen')}
    </button>
  );
}
