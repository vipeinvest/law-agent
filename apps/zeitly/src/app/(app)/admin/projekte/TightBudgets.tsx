import Link from 'next/link';
import { fmtH } from '@/lib/format';
import type { tightBudgets } from '@/lib/project-report';

/** Before the hours are gone is the time to talk to the customer. */
export function TightBudgets({ projects }: { projects: ReturnType<typeof tightBudgets> }) {
  if (!projects.length) return null;
  return (
    <div className="card p-4 mb-4 text-sm" data-testid="tight-budgets">
      <p className="font-semibold">{projects.length === 1 ? 'Bei einem Projekt' : `Bei ${projects.length} Projekten`} ist das Stundenbudget fast verbraucht oder überschritten</p>
      <ul className="mt-1 divide-y divide-line">
        {projects.slice(0, 5).map((p) => (
          <li key={p.id} className="flex flex-wrap justify-between gap-x-3 py-1.5">
            <Link className="min-w-0 text-brand font-medium hover:underline [overflow-wrap:anywhere]" href={`/admin/projekte/${p.id}`}>
              {p.name}
            </Link>
            <span className="tabular-nums">
              {p.used}, {p.left < 0 ? `${fmtH(-p.left)} darüber` : `${fmtH(p.left)} übrig`}
            </span>
          </li>
        ))}
      </ul>
      {projects.length > 5 && <p className="mt-1 text-muted">und {projects.length - 5} weitere in der Liste</p>}
    </div>
  );
}
