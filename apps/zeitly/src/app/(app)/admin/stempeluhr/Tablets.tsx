'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Badge, Spinner } from '@/components/ui';
import { tabletCall } from '@/components/TabletPins';

interface Row {
  id: string;
  name: string;
  paired: boolean;
  seen: string | null;
}

export function Tablets({ tablets, url }: { tablets: Row[]; url: string }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<{ name: string; code: string; minutes: number } | null>(null);

  async function code(t: { id: string; name: string } | { name: string }) {
    setBusy(true);
    setError(null);
    const d = await tabletCall<{ code: string; minutes: number }>('POST', '/api/admin/tablets', 'id' in t ? { id: t.id } : t);
    setBusy(false);
    if ('error' in d) return setError(d.error);
    setFresh({ ...d, name: t.name });
    setName('');
    router.refresh();
  }
  async function remove(t: Row) {
    if (!confirm(`„${t.name}“ entfernen? Am Tablet kann dann niemand mehr stempeln, bis es neu verbunden wird.`)) return;
    setBusy(true);
    setError(null);
    const d = await tabletCall('DELETE', '/api/admin/tablets', { id: t.id });
    setBusy(false);
    if (typeof d === 'object' && d && 'error' in d) return setError(String(d.error));
    setFresh(null);
    router.refresh();
  }
  function add(e: FormEvent) {
    e.preventDefault();
    code({ name: name.trim() });
  }
  return (
    <div className="space-y-4 text-sm">
      {tablets.length > 0 && (
        <ul className="divide-y divide-line">
          {tablets.map((t) => (
            <li key={t.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                <span className="font-medium">{t.name}</span> {t.paired ? <Badge tone="green">verbunden</Badge> : <Badge tone="amber">wartet auf den Code</Badge>}
                {t.seen && <span className="block text-xs text-muted">zuletzt erreichbar {t.seen}</span>}
              </span>
              <span className="flex gap-2">
                <button className="btn-ghost btn-sm border border-line" onClick={() => code({ id: t.id, name: t.name })} disabled={busy}>
                  Neuer Code
                </button>
                <button className="btn-ghost btn-sm border border-line" onClick={() => remove(t)} disabled={busy} aria-label={`${t.name} entfernen`}>
                  Entfernen
                </button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {fresh && (
        <div className="rounded-lg border border-line bg-brand-soft/50 p-4" role="status" data-testid="tablet-code">
          <p className="font-semibold">{fresh.name} verbinden</p>
          <ol className="list-decimal pl-5 mt-2 space-y-1">
            <li>
              Am Tablet <strong className="[overflow-wrap:anywhere]">{url}</strong> öffnen.
            </li>
            <li>Die Seite zum Startbildschirm hinzufügen und von dort öffnen.</li>
            <li>
              Diesen Code eingeben: <strong className="block text-3xl tabular-nums tracking-[0.12em] my-1">{fresh.code}</strong>
            </li>
            <li>Das Tablet auf diese Seite festlegen: am iPad mit „Geführter Zugriff“, auf Android mit „App anheften“.</li>
          </ol>
          <p className="text-muted mt-2">Der Code gilt {fresh.minutes} Minuten und nur einmal.</p>
        </div>
      )}
      <form onSubmit={add} className="flex flex-wrap items-end gap-2">
        <div className="flex-1 min-w-[12rem]">
          <label className="label" htmlFor="tab-name">
            Neues Tablet: Name oder Standort
          </label>
          <input id="tab-name" className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="z. B. Küche" maxLength={60} required />
        </div>
        <button className="btn-primary" disabled={busy || !name.trim()}>
          {busy ? <Spinner /> : 'Code erstellen'}
        </button>
      </form>
      {error && (
        <p role="alert" className="text-red-700">
          {error}
        </p>
      )}
    </div>
  );
}
