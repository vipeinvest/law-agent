import type { Returned as Item } from '@/lib/pay-items';

/** What the office has given back, or closed without paying: a mistake is undone here, also for somebody who has left. */
export function Returned({ title, items, onReopen, busy, testId }: { title: string; items: Item[]; /** Null for whoever only looks. */ onReopen: ((x: Item) => void) | null; busy: boolean; testId: string }) {
  if (!items.length) return null;
  return (
    <details className="text-sm mt-3">
      <summary className="cursor-pointer">{title}</summary>
      <ul className="mt-2 divide-y divide-line" data-testid={testId}>
        {items.map((x) => (
          <li key={x.id} className="py-2 flex items-start justify-between gap-3">
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {x.text}
              <span className="block text-muted">{x.reason}</span>
            </span>
            {onReopen && (
              <button className="btn-ghost btn-sm shrink-0" disabled={busy} onClick={() => onReopen(x)} aria-label={`${x.text} wieder öffnen`}>
                Wieder öffnen
              </button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}
