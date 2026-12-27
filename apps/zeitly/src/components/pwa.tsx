'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { deviceQueue } from '@/lib/offline-queue';
import { CHECK, markStored, pageIsBack, refreshPage } from '@/lib/stored-page';

const RETRY_MS = 30_000;

export function PwaRegister({ userId }: { userId: string }) {
  const t = useT();
  const router = useRouter();
  const [offline, setOffline] = useState(false);
  const [away, setAway] = useState(false); // the device is online, but the server did not answer: this is a stored page
  useEffect(() => {
    if (!('serviceWorker' in navigator) || process.env.NODE_ENV !== 'production') return;
    const sw = navigator.serviceWorker;
    // the login clears the stored pages, and a new version starts with an empty store: keep the clock page of this person ready for offline use
    const keep = () => sw.controller?.postMessage('keep-start-page');
    sw.addEventListener('controllerchange', keep);
    sw.register('/sw.js').catch(() => undefined);
    sw.ready.then((r) => r.active?.postMessage('keep-start-page')).catch(() => undefined);
    return () => sw.removeEventListener('controllerchange', keep);
  }, [userId]);
  useEffect(() => {
    const q = deviceQueue();
    const send = () => q.flush(userId).then((r) => r.sent > 0 && refreshPage(router));
    const on = () => {
      setOffline(false);
      send();
    };
    const off = () => {
      setOffline(true);
      send(); // only notes that the device is offline
    };
    const visible = () => document.visibilityState === 'visible' && send();
    setOffline(!navigator.onLine);
    send();
    window.addEventListener('online', on);
    window.addEventListener('offline', off);
    document.addEventListener('visibilitychange', visible);
    const timer = window.setInterval(() => q.pending(userId).length && document.visibilityState === 'visible' && send(), RETRY_MS);
    return () => {
      window.removeEventListener('online', on);
      window.removeEventListener('offline', off);
      document.removeEventListener('visibilitychange', visible);
      window.clearInterval(timer);
    };
  }, [userId, router]);
  useEffect(() => {
    const ask = new MessageChannel();
    ask.port1.onmessage = (e) => {
      if (e.data !== true) return;
      markStored(true);
      setAway(true);
    };
    navigator.serviceWorker?.controller?.postMessage('stored-page?', [ask.port2]);
    return () => ask.port1.close();
  }, []);
  useEffect(() => {
    if (!away || offline) return;
    let over = false;
    const check = async () => {
      if (!(await pageIsBack()) || over) return;
      over = true;
      await deviceQueue().flush(userId);
      markStored(false);
      setAway(false);
      router.refresh();
    };
    void check();
    const timer = window.setInterval(check, RETRY_MS);
    window.addEventListener(CHECK, check);
    return () => {
      over = true;
      window.clearInterval(timer);
      window.removeEventListener(CHECK, check);
    };
  }, [away, offline, userId, router]);
  if (!offline && !away) return null;
  return (
    <div className="fixed top-0 inset-x-0 z-50 bg-amber-500 text-white text-center text-xs font-semibold py-1" role="status">
      {offline ? t('Offline – Start/Stopp wird gespeichert und später übertragen.') : t('Der Server antwortet gerade nicht. Start/Stopp wird gespeichert und später übertragen.')}
    </div>
  );
}
