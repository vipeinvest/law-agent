'use client';
import { useState, type FormEvent } from 'react';
import { Spinner } from '@/components/ui';
import { tabletCall } from '@/components/TabletPins';

export function PairForm({ signedIn }: { signedIn: string | null }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const d = await tabletCall<{ name: string }>('POST', '/api/tablet/pair', { code });
    if (!('error' in d)) return window.location.reload();
    setBusy(false);
    setError(d.error);
  }
  return (
    <main className="min-h-screen min-h-dvh flex items-center justify-center p-4 bg-paper">
      <form onSubmit={submit} className="card p-6 w-full max-w-md">
        <h1 className="text-2xl font-bold tracking-tight">Dieses Tablet verbinden</h1>
        <p className="text-muted mt-1 mb-5">Danach stempelt das ganze Team hier mit Name und PIN. Den Code erstellt ein Admin unter „Mitarbeiter“, „Stempeluhr“.</p>
        <label className="label" htmlFor="t-code">
          Code
        </label>
        <input id="t-code" className="input !min-h-[56px] text-2xl font-semibold tracking-[0.15em] uppercase" value={code} onChange={(e) => setCode(e.target.value)} placeholder="ABCD-2345" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} required />
        {error && (
          <p role="alert" className="text-sm text-red-700 mt-2">
            {error}
          </p>
        )}
        {signedIn && <p className="text-sm text-amber-800 bg-amber-50 rounded-lg px-3 py-2 mt-3">Auf diesem Gerät ist {signedIn} angemeldet. Beim Verbinden endet diese Anmeldung, weil das Tablet allen gehört.</p>}
        <button className="btn-primary w-full mt-4 !min-h-[56px] text-lg" disabled={busy}>
          {busy ? <Spinner /> : 'Verbinden'}
        </button>
      </form>
    </main>
  );
}
