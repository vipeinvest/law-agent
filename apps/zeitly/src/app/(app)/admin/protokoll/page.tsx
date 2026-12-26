import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { ACTION_LABELS } from '@/lib/audit-labels';
import { fmtDateTime } from '@/lib/format';
import { Card, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

export default async function AuditPage({ searchParams }: { searchParams: { q?: string; page?: string } }) {
  const s = await requireSession('admin');
  const db = await getDb();
  const page = Math.max(1, Number(searchParams.page || 1));
  const q = (searchParams.q || '').trim();
  const params: unknown[] = [s.org.id];
  let where = `a.org_id = $1`;
  if (q) {
    params.push(`%${q.toLowerCase()}%`);
    where += ` and (lower(coalesce(actor_email, u.name, '')) like $2 or lower(action) like $2 or lower(entity) like $2 or lower(coalesce(after::text,'')) like $2)`;
  }
  params.push(100, (page - 1) * 100);
  const { rows } = await db.query<{ id: number; actor: string | null; action: string; entity: string; entity_id: string | null; at: string; ip: string | null; before: unknown; after: unknown }>(`select a.id, coalesce(actor_email, u.name) as actor, action, entity, entity_id, at, ip, before, after from zt_audit_log a left join zt_users u on u.id = a.actor_id where ${where} order by at desc limit $${params.length - 1} offset $${params.length}`, params);
  return (
    <div>
      <PageHeader title="Protokoll" subtitle="Unveränderliches Änderungsprotokoll (wer, wann, was) – Nachweis für Prüfungen" />
      <form className="flex gap-2 mb-3">
        <input name="q" className="input" placeholder="Suche: E-Mail, Aktion, Text" defaultValue={q} />
        <button className="btn-secondary">Suchen</button>
      </form>
      <Card padded={false}>
        <div className="overflow-x-auto p-2">
          <table className="table table-stack stack-2 sm:min-w-[720px] text-xs">
            <thead>
              <tr>
                <th scope="col">Zeit</th>
                <th scope="col">Wer</th>
                <th scope="col">Aktion</th>
                <th scope="col">Objekt</th>
                <th scope="col">Details</th>
                <th scope="col">IP</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td className="whitespace-nowrap">{fmtDateTime(r.at, s.org.time_zone)}</td>
                  <td data-label="Wer" className="break-words">{r.actor}</td>
                  <td data-label="Aktion" className="font-medium">{ACTION_LABELS[r.action] || r.action}</td>
                  <td data-label="Objekt">
                    {r.entity} <span className="text-muted">{r.entity_id?.slice(0, 8)}</span>
                  </td>
                  <td data-label="Details" className="stack-full max-w-[420px]">
                    <details>
                      <summary className="cursor-pointer text-muted">{summarize(r.before, r.after)}</summary>
                      <pre className="whitespace-pre-wrap break-all text-[10px] bg-gray-50 rounded p-2 mt-1">{JSON.stringify({ vorher: r.before, nachher: r.after }, null, 1)}</pre>
                    </details>
                  </td>
                  <td data-label="IP" className="text-muted">{r.ip}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex justify-between p-3 text-sm">
          {page > 1 ? (
            <a className="underline" href={`/admin/protokoll?q=${encodeURIComponent(q)}&page=${page - 1}`}>
              ‹ Neuer
            </a>
          ) : (
            <span />
          )}
          {rows.length === 100 && (
            <a className="underline" href={`/admin/protokoll?q=${encodeURIComponent(q)}&page=${page + 1}`}>
              Älter ›
            </a>
          )}
        </div>
      </Card>
    </div>
  );
}

function summarize(before: unknown, after: unknown): string {
  const a = (after ?? before) as Record<string, unknown> | null;
  if (!a || typeof a !== 'object') return '–';
  const keys = ['date', 'start_at', 'end_at', 'year', 'month', 'type', 'status', 'name', 'email', 'what', 'reason', 'to', 'filename', 'tablet'];
  return keys
    .filter((k) => a[k] != null)
    .map((k) => `${k}: ${String(a[k]).slice(0, 24)}`)
    .join(' · ') || Object.keys(a).slice(0, 4).join(', ');
}
