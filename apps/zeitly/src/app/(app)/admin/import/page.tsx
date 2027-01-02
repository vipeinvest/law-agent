import { getDb } from '@/db/client';
import { requireSession, sessionContext } from '@/lib/auth';
import { fmtDateTime, fmtH } from '@/lib/format';
import { listImports } from '@/lib/import';
import { listUsers } from '@/lib/repo';
import { Card, PageHeader } from '@/components/ui';
import { ImportWizard } from './ImportWizard';
import { UndoImport } from './UndoImport';
import { PlacesProvider } from '@/components/places';
import { orgPlaces } from '@/lib/places';
import { toISODate } from '@/domain/time';

export const dynamic = 'force-dynamic';

export default async function ImportPage() {
  const s = await requireSession('admin');
  const db = await getDb();
  const imports = await listImports(db, s.org.id);
  // the tax adviser has an account, but no times
  const people = (await listUsers(db, s.org.id)).filter((u) => u.role !== 'payroll').map((u) => ({ id: u.id, name: u.name, email: u.email, personnelNo: u.personnel_no }));
  const today = toISODate(new Date(), s.org.time_zone);
  return (
    <div>
      <PageHeader title="Excel-Import" subtitle="Bestehende Zeitaufzeichnungen übernehmen, eingefügt oder als Dateien" />
      <PlacesProvider places={orgPlaces(s.org)}>
        <ImportWizard users={people} today={today} weekly={fmtH(sessionContext(s).rules.normalWeeklyMinutes)} />
      </PlacesProvider>
      {imports.length > 0 && (
        <Card title="Letzte Importe" className="mt-4">
          <ul className="divide-y divide-line text-sm" data-testid="imports">
            {imports.map((j) => (
              <li key={j.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  <span className="font-medium">{j.filename || 'Datei'}</span>
                  <span className="text-muted">
                    {' '}
                    · {fmtDateTime(j.created_at, s.org.time_zone)}
                    {j.by_name && ` · ${j.by_name}`} · {j.rows_imported} von {j.rows_total} Zeilen importiert
                  </span>
                </span>
                {j.undone_at ? <span className="text-xs text-muted">Rückgängig gemacht</span> : j.present > 0 && <UndoImport id={j.id} count={j.present} filename={j.filename || 'Datei'} />}
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
