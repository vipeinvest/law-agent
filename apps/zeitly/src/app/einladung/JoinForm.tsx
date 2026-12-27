'use client';
import { useCallback, useEffect, useState } from 'react';
import { LoginForm } from '@/app/login/LoginForm';
import { Spinner } from '@/components/ui';
import { useT } from '@/i18n/client';
import { tk } from '@/i18n/core';

export function JoinForm() {
  const t = useT();
  const [token, setToken] = useState<string>();
  const [who, setWho] = useState<{ name: string; firm: string } | null>(null);
  const [error, setError] = useState<{ gone: boolean; text: string } | null>(null);

  const look = useCallback(async () => {
    const join = window.location.hash.slice(1);
    setError(null);
    setWho(null);
    setToken(join);
    const res = await fetch('/api/auth/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ join: join.slice(0, 80) }) }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (res?.ok && data) return setWho(data);
    setError({ gone: res?.status === 410, text: data?.error ?? tk('Keine Verbindung. Bitte nochmals versuchen.') });
  }, []);
  useEffect(() => {
    void look();
    // another link opened in the same tab changes only what is behind the #
    window.addEventListener('hashchange', look);
    return () => window.removeEventListener('hashchange', look);
  }, [look]);

  if (error)
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold">{t('Dein Zugang')}</h1>
        <p className="text-sm" role="alert">
          {t.msg(error.text)}
        </p>
        {error.gone ? (
          <>
            <p className="text-sm text-muted">{t('Hast du deinen Zugang schon eingerichtet? Dann melde dich mit deiner E-Mail-Adresse an.')}</p>
            <a href="/login" className="btn-secondary w-full">
              {t('Anmelden')}
            </a>
          </>
        ) : (
          <button type="button" className="btn-primary w-full" onClick={look}>
            {t('Nochmals versuchen')}
          </button>
        )}
      </div>
    );
  if (!who || !token) return <div className="flex justify-center py-6"><Spinner /></div>;
  return (
    <>
      <h1 className="text-xl font-bold mb-2 [overflow-wrap:anywhere]">{t('Dein Zugang bei {firm}', { firm: who.firm })}</h1>
      <p className="text-sm mb-2">{t('Hallo {name},', { name: who.name })}</p>
      <p className="text-sm text-muted mb-5">{t('gib die E-Mail-Adresse ein, mit der du dich künftig anmelden willst. Dorthin bekommst du einen Code, ein Passwort brauchst du nicht. Deine Führungskraft und die Administration sehen die Adresse.')}</p>
      <LoginForm key={token} orgSlug={null} next={null} demoAccounts={[]} join={token} />
    </>
  );
}
