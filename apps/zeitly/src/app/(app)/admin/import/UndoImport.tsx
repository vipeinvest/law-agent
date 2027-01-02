'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Spinner } from '@/components/ui';
import { whileOpen } from '@/components/after-trial';

function UndoImportOpen({ id, count, filename }: { id: string; count: number; filename: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run() {
    if (!confirm(`${count} Buchungen aus „${filename}“ wieder entfernen? Das gilt auch für Buchungen, die seither geändert wurden.`)) return;
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/admin/import?id=${id}`, { method: 'DELETE' }).catch(() => null);
    const d = await res?.json().catch(() => ({}));
    setBusy(false);
    if (!res?.ok) return setError(d?.error || 'Keine Verbindung. Bitte nochmals versuchen.');
    router.refresh();
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button className="btn-secondary btn-sm" onClick={run} disabled={busy}>
        {busy ? <Spinner /> : 'Rückgängig machen'}
      </button>
      {error && <span className="text-xs text-red-700">{error}</span>}
    </span>
  );
}

export const UndoImport = whileOpen(UndoImportOpen);
