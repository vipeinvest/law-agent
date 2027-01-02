'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Card, Spinner } from '@/components/ui';

/** For an account that was created by mistake and never used. */
export function RemovePerson({ id, name }: { id: string; name: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    if (!confirm(`${name} endgültig entfernen? Das lässt sich nicht rückgängig machen.`)) return;
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/users', { method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: [id] }) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    if (res?.ok && d?.removed.length) {
      router.push('/admin/mitarbeiter');
      return router.refresh();
    }
    setBusy(false);
    setError(d?.error ?? (d?.kept?.[0] ? `Nicht entfernt: ${d.kept[0].reason}` : 'Keine Verbindung. Bitte nochmals versuchen.'));
  }
  return (
    <Card title="Irrtümlich angelegt?">
      <p className="text-sm text-muted mb-3">Für {name} gibt es noch keine Aufzeichnungen. Solange das so ist, kannst du die Person wieder entfernen.</p>
      <button type="button" className="btn-secondary btn-sm" onClick={remove} disabled={busy}>
        {busy ? <Spinner /> : 'Person entfernen'}
      </button>
      {error && (
        <p role="alert" className="text-sm text-red-700 mt-2">
          {error}
        </p>
      )}
    </Card>
  );
}
