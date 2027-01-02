'use client';

import { useState } from 'react';
import { Card, Field, Spinner } from '@/components/ui';
import type { PlanCode } from '@/domain/plan-codes';

/** A plan with letters: what they mean is said once. */
export function PlanCodes({ codes, busy, onSubmit }: { codes: PlanCode[]; busy: boolean; onSubmit: (codes: Record<string, string>) => void }) {
  const [times, setTimes] = useState<Record<string, string>>(Object.fromEntries(codes.map((c) => [c.code, c.times])));
  return (
    <Card title="Was heißen die Kürzel?">
      <form
        data-testid="plan-codes"
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(Object.fromEntries(codes.map((c) => [c.code, times[c.code] ?? c.times])));
        }}
      >
        <p className="text-sm text-muted mb-3">Schreib die Zeiten dazu, z. B. 6–14 oder 8–12 und 16–20. Fairhours merkt sie sich für den nächsten Plan. Ohne Zeit trägt es an dem Tag keinen Dienst ein.</p>
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {codes.map((c) => (
            <Field key={c.code} label={c.label ? `${c.code} (${c.label})` : c.code} htmlFor={`code-${c.code}`} hint={c.count === 1 ? 'an 1 Tag' : `an ${c.count} Tagen`}>
              <input id={`code-${c.code}`} className="input" maxLength={60} value={times[c.code] ?? c.times} onChange={(e) => setTimes({ ...times, [c.code]: e.target.value })} aria-invalid={c.unread && times[c.code] === c.times} placeholder="von–bis" />
            </Field>
          ))}
        </div>
        {codes.some((c) => c.unread) && (
          <p role="alert" className="text-sm rounded-lg px-3 py-2 mt-3 bg-red-50 text-red-800">
            Das ist keine Uhrzeit: {codes.filter((c) => c.unread).map((c) => `${c.code} „${c.times}“`).join(', ')}. Bitte von und bis angeben, z. B. 6–14.
          </p>
        )}
        <button className="btn-primary mt-3" disabled={busy}>
          {busy ? <Spinner /> : 'Weiter'}
        </button>
      </form>
    </Card>
  );
}
