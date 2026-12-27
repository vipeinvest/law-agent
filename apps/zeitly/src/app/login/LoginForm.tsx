'use client';
import { useEffect, useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { LanguageSelect } from '@/components/LanguageSelect';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { LANG_COOKIE, tk, type Lang } from '@/i18n/core';
import { rich } from '@/i18n/rich';
import { forget, recall, remember } from '@/lib/tab-memory';

/** The address after the # of a link; a mail program may have damaged it. */
function addressBehind(hash: string): string | null {
  try {
    const s = decodeURIComponent(hash.slice(1));
    return /^[^\s@]+@[^\s@]+$/.test(s) ? s : null;
  } catch {
    return null;
  }
}

export function LoginForm({ orgSlug, next, demoAccounts, join }: { orgSlug: string | null; next: string | null; demoAccounts: Array<{ email: string; name: string; role: string; org: string }>; /** From the link for people without an address: the one entered here becomes theirs. */ join?: string }) {
  const t = useT();
  const router = useRouter();
  /** Chosen here just now: then it is also kept with the account. */
  const [lang, setLang] = useState<Lang>();
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [step, setStep] = useState<'email' | 'code'>('email');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [limited, setLimited] = useState(false);
  const [digits, setDigits] = useState(6);
  const [repeated, setRepeated] = useState(false);
  const [choose, setChoose] = useState<Array<{ slug: string; name: string; isNew: boolean; payroll: boolean }> | null>(null);
  const [demoCode, setDemoCode] = useState<string | null>(null);

  /** One step per link: the address one person has entered never goes with the link of another. */
  const kept = join ? `join:${join.slice(0, 16)}` : 'login';

  // without a link only shown to somebody who is not signed in: an ended login leaves no page of that person behind
  useEffect(() => (join ? undefined : navigator.serviceWorker?.controller?.postMessage('signed-out')), [join]);
  // back from the mail app, and the phone has loaded the page anew: the code can still be entered
  useEffect(() => {
    const waiting = recall<{ email: string; digits: number }>(kept, 10);
    if (!waiting) {
      // the button of an invitation brings the address along
      const invited = addressBehind(window.location.hash);
      if (!invited) return;
      setEmail(invited);
      return window.history.replaceState(null, '', window.location.pathname + window.location.search);
    }
    setEmail(waiting.email);
    setDigits(waiting.digits);
    setStep('code');
  }, [kept]);

  function speak(next: Lang) {
    document.cookie = `${LANG_COOKIE}=${next}; path=/; max-age=${400 * 86400}; samesite=lax${window.location.protocol === 'https:' ? '; secure' : ''}`;
    setLang(next);
    setError(null);
    router.refresh();
  }

  async function requestCode(e?: FormEvent) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, lang, join }) });
      const data = await res.json();
      setLimited(res.status === 429);
      if (!res.ok) throw new Error(data.error || tk('Anmelden nicht möglich. Bitte nochmals versuchen.'));
      setDemoCode(data.demoCode ?? null);
      setDigits(data.digits ?? 6);
      setRepeated(!!data.repeated);
      setStep('code');
      remember(kept, { email, digits: data.digits ?? 6 });
    } catch (err) {
      setError(t.msg(err instanceof Error && !(err instanceof TypeError) ? err.message : tk('Keine Verbindung. Bitte nochmals versuchen.')));
    } finally {
      setBusy(false);
    }
  }

  async function verify(e?: FormEvent, org = orgSlug, page = next) {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/api/auth/verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, code, org, lang, join }) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || tk('Anmelden nicht möglich. Bitte nochmals versuchen.'));
      if (data.choose) return setChoose(data.choose);
      forget(kept);
      router.replace(page || data.redirect || '/');
      router.refresh();
    } catch (err) {
      setChoose(null);
      setError(t.msg(err instanceof Error && !(err instanceof TypeError) ? err.message : tk('Keine Verbindung. Bitte nochmals versuchen.')));
    } finally {
      setBusy(false);
    }
  }

  if (choose)
    return (
      <div className="space-y-3">
        <p className="text-sm">{t('Du bist in mehreren Firmen angelegt. Wo möchtest du dich anmelden?')}</p>
        {/* the first one is the one used last */}
        {choose.filter((o) => o.payroll).length > 1 && (
          <button type="button" className="btn-primary w-full" disabled={busy} onClick={() => verify(undefined, choose.find((o) => o.payroll)!.slug, '/firmen')}>
            {t('Alle Firmen im Überblick')}
          </button>
        )}
        {choose.map((o) => (
          <button key={o.slug} type="button" className="btn-secondary w-full !justify-between gap-3 text-left" disabled={busy} onClick={() => verify(undefined, o.slug)}>
            <span className="min-w-0 [overflow-wrap:anywhere]">{o.name}</span>
            {o.isNew && <span className="text-xs text-muted shrink-0">{t('noch nie angemeldet')}</span>}
          </button>
        ))}
      </div>
    );
  return (
    <div>
      {step === 'email' ? (
        <form onSubmit={requestCode} className="space-y-4">
          <div>
            <label className="label" htmlFor="email">
              {t('E-Mail-Adresse')}
            </label>
            <input id="email" className="input" type="email" autoComplete="email" inputMode="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </div>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button className="btn-primary w-full" disabled={busy || !email}>
            {busy ? <Spinner /> : t('Code anfordern')}
          </button>
          {limited && (
            <button type="button" className="text-sm text-muted underline w-full" onClick={() => { setError(null); setStep('code'); }}>
              {t('Ich habe schon einen Code')}
            </button>
          )}
          {demoAccounts.length > 0 && (
            <details className="text-sm">
              <summary className="cursor-pointer text-muted">{t('Demo-Konten anzeigen')}</summary>
              <ul className="mt-2 space-y-1 max-h-56 overflow-auto">
                {demoAccounts.map((a) => (
                  <li key={a.email}>
                    <button type="button" className="text-left w-full px-2 py-1 rounded hover:bg-black/5" onClick={() => setEmail(a.email)}>
                      <span className="font-medium">{a.name}</span> <span className="text-muted">· {a.role} · {a.org}</span>
                      <div className="text-xs text-muted">{a.email}</div>
                    </button>
                  </li>
                ))}
              </ul>
            </details>
          )}
        </form>
      ) : (
        <form onSubmit={verify} className="space-y-4">
          <p className="text-sm">
            {rich(t, join ? 'Wir haben einen Code an {email} gesendet.' : 'Wir haben einen Code an {email} gesendet, falls ein Konto besteht.', { email: <strong className="[overflow-wrap:anywhere]">{email}</strong> })}
            {repeated && ` ${t('Der Code aus der letzten E-Mail gilt weiter, wir haben ihn nicht noch einmal geschickt.')}`}
          </p>
          {demoCode && (
            <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-2" data-testid="demo-code">
              {t('Demo-Modus – dein Code:')} <strong className="tracking-widest">{demoCode}</strong>
            </p>
          )}
          <div>
            <label className="label" htmlFor="code">
              {t('{n}-stelliger Code', { n: digits })}
            </label>
            <input id="code" className={`input text-center text-2xl font-bold ${digits === 6 && code.length <= 6 ? 'tracking-[0.5em]' : 'tracking-widest'}`} inputMode="numeric" pattern="[0-9]{6}|[0-9]{10}" maxLength={10} autoComplete="one-time-code" required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
          </div>
          {error && <p className="text-sm text-red-700">{error}</p>}
          <button className="btn-primary w-full" disabled={busy || (code.length !== 6 && code.length !== 10)}>
            {busy ? <Spinner /> : t('Anmelden')}
          </button>
          <div className="flex justify-between text-sm">
            <button type="button" className="text-muted underline" onClick={() => { forget(kept); setError(null); setLimited(false); setStep('email'); }}>
              {t('Andere E-Mail')}
            </button>
            <button type="button" className="text-muted underline" onClick={() => requestCode()} disabled={busy}>
              {t('Code erneut senden')}
            </button>
          </div>
        </form>
      )}
      <div className="mt-5 pt-4 border-t border-line">
        <LanguageSelect value={lang ?? t.lang} onChange={speak} />
      </div>
    </div>
  );
}
