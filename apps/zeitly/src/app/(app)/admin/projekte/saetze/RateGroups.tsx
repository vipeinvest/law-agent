'use client';
import { useState, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { Trash2 } from 'lucide-react';
import { Card, Spinner } from '@/components/ui';
import { useAfterTrial } from '@/components/after-trial';
import { parseEuro } from '@/domain/costs';

interface Group {
  id: string;
  name: string;
  /** As typed. */
  rate: string;
}
interface Props {
  groups: Array<{ id: string; name: string; rate: number }>;
  people: Array<{ id: string; name: string; active: boolean; groupId: string | null }>;
}
const EXAMPLES = ['z. B. Projektleitung', 'z. B. Technik', 'z. B. Zeichnen'];
const asText = (n: number) => n.toFixed(2).replace('.', ',').replace(/,00$/, '');
const empty = (): Group => ({ id: crypto.randomUUID(), name: '', rate: '' });

/** The groups and who belongs to them, saved together. */
export function RateGroups({ groups, people }: Props) {
  const router = useRouter();
  const over = useAfterTrial();
  // three lines to begin with say more than an empty table; the ids come after the page is shown, so that server and browser agree
  const [list, setList] = useState<Group[]>(groups.length ? groups.map((g) => ({ ...g, rate: asText(g.rate) })) : EXAMPLES.map((_, i) => ({ id: `new-${i}`, name: '', rate: '' })));
  const [of, setOf] = useState<Record<string, string>>(Object.fromEntries(people.map((p) => [p.id, p.groupId ?? ''])));
  const [msg, setMsg] = useState<{ text: string; bad?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const change = (id: string, more: Partial<Group>) => {
    setMsg(null);
    setList((l) => l.map((g) => (g.id === id ? { ...g, ...more } : g)));
  };
  const named = list.filter((g) => g.name.trim());
  async function save(e: FormEvent) {
    e.preventDefault();
    const filled = list.filter((g) => g.name.trim() || g.rate.trim());
    const wrong = filled.find((g) => !g.name.trim() || parseEuro(g.rate) === null || parseEuro(g.rate)! > 9999);
    if (wrong) return setMsg({ text: wrong.name.trim() ? `Bitte bei „${wrong.name.trim()}“ den Satz als Betrag angeben, z. B. 95 oder 95,50.` : 'Bitte auch einen Namen für die Gruppe eintragen.', bad: true });
    const ids = new Map(filled.map((g) => [g.id, g.id.startsWith('new-') ? crypto.randomUUID() : g.id]));
    const body = {
      groups: filled.map((g) => ({ id: ids.get(g.id)!, name: g.name.trim(), rate: parseEuro(g.rate)! })),
      removed: groups.filter((g) => !ids.has(g.id)).map((g) => g.id),
      people: people.filter((p) => (of[p.id] || null) !== p.groupId).map((p) => ({ id: p.id, groupId: ids.get(of[p.id]) ?? null })),
    };
    setBusy(true);
    const res = await fetch('/api/admin/rate-groups', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).catch(() => null);
    const d = await res?.json().catch(() => null);
    setBusy(false);
    if (!res?.ok) return setMsg({ text: d?.error || 'Keine Verbindung. Bitte nochmals versuchen.', bad: true });
    setList(filled.map((g) => ({ ...g, id: ids.get(g.id)! })));
    setOf((now) => Object.fromEntries(Object.entries(now).map(([id, g]) => [id, ids.get(g) ?? ''])));
    setMsg({ text: 'Gespeichert.' });
    router.refresh();
  }
  return (
    <form onSubmit={save} className="space-y-4">
      <Card title="Gruppen">
        <p className="text-sm text-muted mb-3 max-w-prose">Die Sätze gelten für alle Projekte, bei denen als Abrechnung „Satz je Gruppe“ gewählt ist. Im Nachweis für den Kunden stehen die Gruppen mit Stunden, Satz und Betrag. Ein neuer Satz gilt auch für Nachweise über frühere Monate, die du erst danach herunterlädst.</p>
        <div className="flex gap-2 mb-1 text-sm text-muted" aria-hidden>
          <span className="flex-1">Gruppe</span>
          <span className={`text-right ${over ? '' : 'mr-12'}`}>€ je Stunde</span>
        </div>
        <ul className="space-y-2" data-testid="rate-groups">
          {list.map((g, i) => (
            <li key={g.id} className="flex items-center gap-2">
              <input autoFocus={g.id === added} className="input flex-1 min-w-0" aria-label={`Name der Gruppe ${i + 1}`} placeholder={EXAMPLES[i] ?? 'Name'} maxLength={60} value={g.name} disabled={over} onChange={(e) => change(g.id, { name: e.target.value })} />
              <input className="input w-24 text-right" aria-label={`Satz der Gruppe ${i + 1} in Euro je Stunde, netto`} inputMode="decimal" placeholder="0" value={g.rate} disabled={over} onChange={(e) => change(g.id, { rate: e.target.value })} />
              {!over && (
                <button type="button" className="btn-ghost w-10 px-0 shrink-0" aria-label={`Gruppe ${i + 1} entfernen`} onClick={() => setList((l) => l.filter((x) => x.id !== g.id))}>
                  <Trash2 className="w-4 h-4" aria-hidden />
                </button>
              )}
            </li>
          ))}
        </ul>
        {!over && (
          <button
            type="button"
            className="btn-secondary btn-sm mt-3"
            onClick={() => {
              const g = empty();
              setList((l) => [...l, g]);
              setAdded(g.id);
            }}
          >
            + Gruppe
          </button>
        )}
      </Card>
      <Card title="Wer gehört wohin?">
        <ul className="divide-y divide-line">
          {people.map((p) => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm font-medium min-w-0 [overflow-wrap:anywhere]">
                {p.name}
                {!p.active && <span className="text-xs text-muted font-normal"> nicht mehr aktiv</span>}
              </span>
              <select className="input w-44 sm:w-56 shrink-0" aria-label={`Gruppe von ${p.name}`} value={named.some((g) => g.id === of[p.id]) ? of[p.id] : ''} disabled={over || !named.length} onChange={(e) => setOf({ ...of, [p.id]: e.target.value })}>
                <option value="">keine</option>
                {named.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
            </li>
          ))}
        </ul>
        <p className="text-xs text-muted mt-2">Die Leute selbst sehen weder Gruppe noch Satz.</p>
      </Card>
      {!over && (
        <div className="flex flex-wrap items-center gap-3">
          <button className="btn-primary" disabled={busy}>
            {busy ? <Spinner /> : 'Speichern'}
          </button>
          {msg && (
            <p role={msg.bad ? 'alert' : 'status'} className={`text-sm ${msg.bad ? 'text-red-700' : ''}`}>
              {msg.text}
            </p>
          )}
        </div>
      )}
    </form>
  );
}
