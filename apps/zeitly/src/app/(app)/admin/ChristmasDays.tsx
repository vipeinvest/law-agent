'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { FreeDays } from '@/components/FreeDays';
import { Card, Spinner } from '@/components/ui';

/** Asked once, before December is closed: half a day of pay hangs on the answer for everybody. */
export function ChristmasDays({ initial }: { initial: Record<string, number> }) {
  const router = useRouter();
  const [v, setV] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    setBusy(true);
    setError(null);
    const res = await fetch('/api/admin/org', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ rules: { extraHolidays: v } }) }).catch(() => null);
    setBusy(false);
    if (!res) return setError('Nicht gespeichert: Keine Verbindung. Bitte nochmals versuchen.');
    if (!res.ok) return setError((await res.json().catch(() => null))?.error || 'Nicht gespeichert.');
    router.refresh();
  }
  return (
    <Card title="24. und 31. Dezember" className="mb-4">
      <div data-testid="christmas-days" className="space-y-3 text-sm">
        <p className="max-w-2xl text-muted">Das sind keine gesetzlichen Feiertage. Ob ein halber Tag frei ist, steht in eurem Kollektivvertrag oder habt ihr im Betrieb vereinbart. Freie Stunden schreibt Fairhours allen gut, die an dem Tag arbeiten würden. Bis du es festlegst, rechnet Fairhours mit je einem halben Tag.</p>
        <FreeDays value={v} onChange={setV} />
        {error && (
          <p role="alert" className="text-red-700">
            {error}
          </p>
        )}
        <button className="btn-primary btn-sm" disabled={busy} onClick={save}>
          {busy ? <Spinner /> : 'Festlegen'}
        </button>
        <p className="text-xs text-muted">Gilt für jedes Jahr. Ändern kannst du es unter „Einstellungen“ bei den Arbeitszeitregeln.</p>
      </div>
    </Card>
  );
}
