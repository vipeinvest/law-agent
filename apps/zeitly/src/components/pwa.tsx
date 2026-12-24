'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { deviceQueue } from '@/lib/offline-queue';

const RETRY_MS = 30_000;

export function PwaRegister({ userId }: { userId: string }) {
  const router = useRouter();
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if ('serviceWorker' in navigator && process.env.NODE_ENV === 'production') {
      navigator.serviceWorker.register('/sw.js').catch(() => undefined);
      // the login clears the stored pages; keep the clock page of this person ready for offline use
      navigator.serviceWorker.ready.then((r) => r.active?.postMessage('keep-start-page')).catch(() => undefined);
    }
    const q = deviceQueue();
    const send = () => q.flush(userId).then((r) => r.sent > 0 && router.refresh());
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
  if (!offline) return null;
  return <div className="fixed top-0 inset-x-0 z-50 bg-amber-500 text-white text-center text-xs font-semibold py-1">Offline – Start/Stopp wird gespeichert und später übertragen.</div>;
}
