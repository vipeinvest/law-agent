'use client';
import { useRouter } from 'next/navigation';

export function HideSteps() {
  const router = useRouter();
  async function hide() {
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ startHidden: true }) }).catch(() => null);
    if (res?.ok) router.refresh();
  }
  return (
    <button className="text-sm text-muted underline" onClick={hide}>
      Ausblenden
    </button>
  );
}
