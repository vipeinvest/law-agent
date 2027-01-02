'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useT } from '@/i18n/client';
import { dropSlip, sendSlips, SLIPS_CHANGED, waitingSlips, type WaitingSlip } from '@/lib/slip-queue';
import { refreshPage } from '@/lib/stored-page';

/** Work slips that are still on this phone: sent as soon as there is a connection, and said until then. */
export function SlipsWaiting({ userId }: { userId: string }) {
  const t = useT();
  const router = useRouter();
  const [list, setList] = useState<WaitingSlip[]>([]);
  useEffect(() => {
    const look = () => setList(waitingSlips(userId));
    const send = () => void (waitingSlips(userId).some((w) => !w.error) && sendSlips(userId).then((sent) => sent.length && refreshPage(router)));
    let soon = 0;
    // usually it is sent the next moment
    const later = () => {
      window.clearTimeout(soon);
      soon = window.setTimeout(look, 700);
    };
    look();
    send();
    // the page for slips has to be there in a cellar as well
    navigator.serviceWorker?.ready.then((r) => r.active?.postMessage('keep-slips-page')).catch(() => undefined);
    window.addEventListener(SLIPS_CHANGED, later);
    window.addEventListener('storage', look);
    window.addEventListener('online', send);
    const timer = window.setInterval(() => document.visibilityState === 'visible' && send(), 30_000);
    return () => {
      window.removeEventListener(SLIPS_CHANGED, later);
      window.removeEventListener('storage', look);
      window.removeEventListener('online', send);
      window.clearInterval(timer);
      window.clearTimeout(soon);
    };
  }, [userId, router]);
  const refused = list.filter((w) => w.error);
  const waiting = list.length - refused.length;
  if (!list.length) return null;
  return (
    <div className="rounded-lg bg-amber-50 text-amber-900 text-sm px-3 py-2 space-y-2" role="status" data-testid="slips-waiting">
      {waiting > 0 && <p>{waiting === 1 ? t('Ein Arbeitsschein wartet auf diesem Handy auf das Netz.') : t('{n} Arbeitsscheine warten auf diesem Handy auf das Netz.', { n: waiting })}</p>}
      {refused.map((w) => (
        <p key={w.slip.request}>
          {t('Der Arbeitsschein für {name} wurde nicht angenommen.', { name: w.slip.customer || w.slip.date })} {t.msg(w.error!)}{' '}
          <button type="button" className="underline" onClick={() => confirm(t('Arbeitsschein verwerfen? Die Unterschrift geht dabei verloren.')) && dropSlip(w.slip.request)}>{t('Verwerfen')}</button>
        </p>
      ))}
    </div>
  );
}
