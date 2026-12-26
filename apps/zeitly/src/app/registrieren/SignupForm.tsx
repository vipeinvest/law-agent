'use client';
import { useEffect, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Field, Spinner } from '@/components/ui';
import { HoursInput } from '@/components/HourInputs';
import { parseHours } from '@/domain/hours';
import { forget, recall, remember } from '@/lib/tab-memory';

const post = async (url: string, body: object) => {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
  const data = await res?.json().catch(() => null);
  return { ok: !!res?.ok && !!data, data, error: data?.error ?? 'Keine Verbindung. Bitte nochmals versuchen.', code: data?.details?.code as string | undefined };
};

export function SignupForm({ termsUrl, dpaUrl, adviser }: { termsUrl: string; dpaUrl: string; /** Whose link it was. */ adviser: { token: string; name: string; email: string } | null }) {
  const router = useRouter();
  const [v, setV] = useState({ company: '', name: '', email: '' });
  const [week, setWeek] = useState('38,5');
  const [other, setOther] = useState('');
  const [weekend, setWeekend] = useState(false);
  const [access, setAccess] = useState<boolean | null>(null);
  /** The link that went out with the request; another one opened since needs its own answer. */
  const [via, setVia] = useState<string | null>(null);
  const [accepted, setAccepted] = useState(false);
  const [signup, setSignup] = useState<{ id: string; demoCode?: string } | null>(null);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [again, setAgain] = useState(false);
  const [done, setDone] = useState(false);
  const field = (key: keyof typeof v) => ({ id: key, className: 'input', required: true, value: v[key], onChange: (e: { target: { value: string } }) => setV({ ...v, [key]: e.target.value }) });

  // back from the mail app, and the phone has loaded the page anew: the code can still be entered
  useEffect(() => {
    const waiting = recall<{ v: typeof v; week: string; other: string; weekend: boolean; access?: boolean | null; via?: string | null; signup: { id: string; demoCode?: string } }>('signup', 30);
    if (!waiting) return;
    setV(waiting.v);
    setWeek(waiting.week);
    setOther(waiting.other);
    setWeekend(waiting.weekend);
    setVia(waiting.via ?? null);
    if ((waiting.via ?? adviser?.token) === adviser?.token) setAccess(waiting.access ?? null);
    setAccepted(true);
    setSignup(waiting.signup);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, when the page opens

  async function request(e?: FormEvent) {
    e?.preventDefault();
    const weeklyMinutes = parseHours(week === 'other' ? other : week);
    if (weeklyMinutes === null || weeklyMinutes < 1200 || weeklyMinutes > 2400) return setError('Bitte die Wochenstunden angeben, 20 bis 40.');
    const token = signup ? via : adviser && access ? adviser.token : null;
    if (!signup && adviser && access === null) return setError(`Bitte wählen, ob ${adviser.name} Zugang bekommt.`);
    setBusy(true);
    setError(null);
    const r = await post('/api/signup', { ...v, weeklyMinutes, weekend, accepted, ...(token && { adviser: token }) });
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setAgain(!!signup);
    setSignup(r.data);
    setVia(token);
    remember('signup', { v, week, other, weekend, access, via: token, signup: r.data });
    setCode('');
  }
  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await post('/api/signup/verify', { id: signup!.id, code });
    if (r.ok) {
      forget('signup');
      router.replace(r.data.redirect);
      return router.refresh();
    }
    setBusy(false);
    setDone(r.code === 'done');
    setError(r.error);
  }

  const problem = error && (
    <p role="alert" className="text-sm text-red-700">
      {error}{' '}
      {done && (
        <Link href="/login" className="underline font-medium">
          Zur Anmeldung
        </Link>
      )}
    </p>
  );
  if (signup)
    return (
      <form onSubmit={verify} className="space-y-4">
        <p className="text-sm" role="status">
          Wir haben einen {again ? 'neuen Code' : 'Code'} an <strong className="[overflow-wrap:anywhere]">{v.email}</strong> gesendet. Er gilt 30 Minuten{again && ', der frühere gilt nicht mehr'}.
        </p>
        {signup.demoCode && (
          <p className="text-sm bg-amber-50 border border-amber-200 rounded-lg p-2" data-testid="demo-code">
            Demo-Modus – dein Code: <strong className="tracking-widest">{signup.demoCode}</strong>
          </p>
        )}
        <Field label="6-stelliger Code" htmlFor="code">
          <input id="code" className="input text-center text-2xl font-bold tracking-[0.5em]" inputMode="numeric" maxLength={6} autoComplete="one-time-code" required autoFocus value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
        </Field>
        {problem}
        <button className="btn-primary w-full" disabled={busy || code.length !== 6}>
          {busy ? <Spinner /> : 'Firma anlegen'}
        </button>
        <div className="flex justify-between text-sm">
          <button type="button" className="text-muted underline" onClick={() => { forget('signup'); setError(null); setSignup(null); }}>
            Angaben ändern
          </button>
          <button type="button" className="text-muted underline" onClick={() => request()} disabled={busy}>
            Neuen Code senden
          </button>
        </div>
      </form>
    );
  return (
    <form onSubmit={request} className="space-y-4">
      <Field label="Firma" htmlFor="company">
        <input {...field('company')} autoComplete="organization" maxLength={120} placeholder="Tischlerei Holzer GmbH" autoFocus />
      </Field>
      <Field label="Dein Name" htmlFor="name">
        <input {...field('name')} autoComplete="name" maxLength={120} />
      </Field>
      <Field label="Deine E-Mail-Adresse" htmlFor="email" hint="Damit meldest du dich an, ohne Passwort.">
        <input {...field('email')} type="email" autoComplete="email" maxLength={200} />
      </Field>
      <fieldset>
        <legend className="label">Wochenstunden bei Vollzeit</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {[['38,5', '38,5'], ['40', '40'], ['other', 'andere']].map(([value, label]) => (
            <label key={value} className="flex items-center gap-2 min-h-[2.75rem]">
              <input type="radio" name="week" checked={week === value} onChange={() => setWeek(value)} /> {label}
            </label>
          ))}
        </div>
        {week === 'other' && (
          <div className="mt-2 max-w-[12rem]">
            <label className="label" htmlFor="other">
              Stunden pro Woche
            </label>
            <HoursInput id="other" value={other} onChange={setOther} />
          </div>
        )}
        <p className="text-xs text-muted mt-1">Laut Kollektivvertrag. Du kannst das später je Person ändern.</p>
      </fieldset>
      <fieldset>
        <legend className="label">Wann arbeitet dein Team?</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {([[false, 'Montag bis Freitag'], [true, 'auch am Wochenende']] as const).map(([value, label]) => (
            <label key={label} className="flex items-center gap-2 min-h-[2.75rem]">
              <input type="radio" name="weekend" checked={weekend === value} onChange={() => setWeekend(value)} /> {label}
            </label>
          ))}
        </div>
        {weekend && <p className="text-xs text-muted mt-1">Etwa im Gastgewerbe, im Handel oder in der Pflege. Du planst die Tage im Dienstplan, und Fairhours prüft die Wochenruhe an beliebigen Tagen statt nur am Wochenende. Beides lässt sich später ändern.</p>}
      </fieldset>
      {adviser && (
        <fieldset data-testid="adviser">
          <legend className="label [overflow-wrap:anywhere]">
            Soll {adviser.name} ({adviser.email}) Zugang für die Lohnverrechnung bekommen?
          </legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-sm">
            {([[true, 'Ja'], [false, 'Nein, noch nicht']] as const).map(([value, label]) => (
              <label key={label} className="flex items-center gap-2 min-h-[2.75rem]">
                <input type="radio" name="access" checked={access === value} onChange={() => (setAccess(value), setError(null))} /> {label}
              </label>
            ))}
          </div>
          <p className="text-xs text-muted mt-1">Du hast den Einladungslink dieser Person geöffnet. Mit dem Zugang sieht sie die Monatsdaten aller Mitarbeiter:innen, holt sie für die Lohnverrechnung ab und kann Lohnzettel verteilen. Zeiten ändern kann sie nicht. Du kannst den Zugang jederzeit entziehen.</p>
        </fieldset>
      )}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" className="mt-1" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} />
        <span>
          Ich registriere mich für ein Unternehmen und stimme den{' '}
          <a href={termsUrl} target="_blank" rel="noopener" className="underline">
            Nutzungsbedingungen
          </a>{' '}
          und dem{' '}
          <a href={dpaUrl} target="_blank" rel="noopener" className="underline">
            Vertrag zur Auftragsverarbeitung
          </a>{' '}
          zu.
        </span>
      </label>
      {problem}
      <button className="btn-primary w-full" disabled={busy || !accepted}>
        {busy ? <Spinner /> : 'Weiter'}
      </button>
    </form>
  );
}
