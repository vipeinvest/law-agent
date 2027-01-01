import Link from 'next/link';
import clsx from 'clsx';
import { Download } from 'lucide-react';
import { getDb } from '@/db/client';
import { totalOf } from '@/domain/work-slip';
import { requireSession } from '@/lib/auth';
import { listSlips, missingHours } from '@/lib/work-slips';
import { EmptyState, PageHeader } from '@/components/ui';
import { SlipsTable } from './SlipsTable';

export const dynamic = 'force-dynamic';
const MOST = 500;

export default async function OfficeSlipsPage({ searchParams }: { searchParams: { alle?: string; projekt?: string } }) {
  const s = await requireSession('admin');
  const db = await getDb();
  const open = searchParams.alle !== '1';
  const projectId = /^[0-9a-f-]{36}$/i.test(searchParams.projekt ?? '') ? searchParams.projekt : undefined;
  const slips = await listSlips(db, s.org.id, { open: open || undefined, projectId }, MOST);
  const booked = await missingHours(db, s.org, slips);
  const query = (all: boolean) => `/admin/arbeitsscheine?${new URLSearchParams({ ...(all && { alle: '1' }), ...(projectId && { projekt: projectId }) })}`;
  return (
    <div>
      <PageHeader title="Arbeitsscheine" subtitle={projectId && slips[0]?.project ? slips[0].project : 'Was deine Leute beim Kunden gemacht haben, unterschrieben für die Rechnung'} />
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <nav className="flex gap-2" aria-label="Auswahl">
          <Link href={query(false)} aria-current={open ? 'page' : undefined} className={clsx('btn btn-sm', open ? 'btn-secondary' : 'btn-ghost')}>Noch nicht verrechnet</Link>
          <Link href={query(true)} aria-current={open ? undefined : 'page'} className={clsx('btn btn-sm', open ? 'btn-ghost' : 'btn-secondary')}>Alle</Link>
        </nav>
        {slips.length > 0 && (
          <a className="btn-secondary btn-sm" href={`/api/export/slips?${new URLSearchParams({ ...(open && { offen: '1' }), ...(projectId && { projekt: projectId }) })}`}>
            <Download className="w-4 h-4" /> Alle in einem PDF
          </a>
        )}
      </div>
      {slips.length ? (
        <SlipsTable open={open} rows={slips.map((x) => ({ id: x.id, no: x.no, date: x.date, by: x.by, customer: x.customer, project: x.project, projectId: x.projectId, done: x.done, material: x.material.length, minutes: totalOf(x.lines), signed: !!x.signedAt, billedOn: x.billedOn, booked: booked.get(x.id) ?? null }))} />
      ) : (
        <EmptyState title={open ? 'Nichts offen' : 'Noch keine Arbeitsscheine'} text={open ? 'Alle Arbeitsscheine sind verrechnet.' : 'Deine Leute schreiben sie am Handy unter „Arbeitsscheine“ und lassen den Kunden dort unterschreiben.'} />
      )}
      {slips.length === MOST && <p className="text-sm text-muted mt-3">Gezeigt werden die neuesten {MOST}.</p>}
    </div>
  );
}
