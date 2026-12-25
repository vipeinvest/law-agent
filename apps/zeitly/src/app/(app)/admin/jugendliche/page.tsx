import Link from 'next/link';
import { Download } from 'lucide-react';
import { getDb } from '@/db/client';
import { requireSession } from '@/lib/auth';
import { departmentsOf, listDepartments } from '@/lib/departments';
import { fmtDate } from '@/lib/format';
import { listUsers } from '@/lib/repo';
import { DETAIL_LABELS, IN_RECORD, youthRegister, type YouthEntry } from '@/lib/youth-register';
import { DepartmentTabs } from '@/components/DepartmentTabs';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { YouthButton } from './YouthButton';

export const dynamic = 'force-dynamic';

export default async function YouthPage({ searchParams }: { searchParams: { abt?: string } }) {
  const s = await requireSession('admin');
  const db = await getDb();
  const everybody = await youthRegister(db, s.org);
  const ids = new Set(everybody.map((e) => e.id));
  const users = (await listUsers(db, s.org.id, { includeInactive: true })).filter((u) => ids.has(u.id));
  const { departments, department } = departmentsOf(await listDepartments(db, s.org.id), users, searchParams.abt);
  const entries = everybody.filter((e) => !department || users.find((u) => u.id === e.id)?.department_id === department);
  const parts: Array<[string, YouthEntry[]]> = [['Unter 18', entries.filter((e) => !e.former && !e.upcoming)], ['Fangen erst an', entries.filter((e) => !e.former && e.upcoming)], ['Früher im Verzeichnis', entries.filter((e) => e.former)]];
  return (
    <div className="space-y-4">
      <PageHeader
        title="Verzeichnis der Jugendlichen"
        subtitle="Pflicht für jeden Betrieb, der Personen unter 18 beschäftigt (§ 26 KJBG)"
        action={
          entries.some((e) => !e.upcoming) ? (
            <a href={`/api/export/youth${department ? `?abt=${department}` : ''}`} className="btn-primary btn-sm">
              <Download className="w-4 h-4" /> PDF
            </a>
          ) : undefined
        }
      />
      <DepartmentTabs departments={departments} current={department} href={(id) => `/admin/jugendliche${id ? `?abt=${id}` : ''}`} />
      {!entries.length ? (
        <Card>
          <EmptyState title="Niemand unter 18" text="Trag bei der Person in den Stammdaten das Geburtsdatum ein. Bis zum 18. Geburtstag steht sie dann hier." />
        </Card>
      ) : (
        parts.map(
          ([title, list]) =>
            list.length > 0 && (
              <Card key={title} title={title} padded={false}>
                <ul className="divide-y divide-line" data-testid={title === 'Unter 18' ? 'youth' : undefined}>
                  {list.map((e) => (
                    <li key={e.id} className="p-4 flex items-start justify-between gap-3 text-sm">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <Link href={`/admin/mitarbeiter/${e.id}`} className="font-semibold hover:underline">
                          {e.name}
                        </Link>
                        <p className="text-muted">
                          geboren {fmtDate(e.birthDate)}
                          {e.startDate && `, ${e.upcoming ? 'Eintritt am' : e.former ? 'Eintritt war am' : 'im Betrieb seit'} ${fmtDate(e.startDate)}`}
                          {e.offSince && `, nicht mehr im Verzeichnis seit ${fmtDate(e.offSince)}`}
                        </p>
                        <dl className="mt-1">
                          {(Object.keys(DETAIL_LABELS) as Array<keyof typeof DETAIL_LABELS>)
                            .filter((k) => e[k])
                            .map((k) => (
                              <div key={k}>
                                <dt className="inline text-muted">{DETAIL_LABELS[k]}:</dt> <dd className="inline">{e[k]}</dd>
                              </div>
                            ))}
                        </dl>
                        {e.missing.length > 0 && (
                          <p className="mt-1.5">
                            <Badge tone="amber">Fehlt</Badge> <span className="text-amber-800">{e.missing.join(', ')}</span>
                            {e.missing.some((m) => IN_RECORD.includes(m)) && (
                              <>
                                {' · '}
                                <Link className="underline" href={`/admin/mitarbeiter/${e.id}?tab=stammdaten`}>
                                  Stammdaten öffnen
                                </Link>
                              </>
                            )}
                          </p>
                        )}
                      </div>
                      <YouthButton entry={e} />
                    </li>
                  ))}
                </ul>
              </Card>
            ),
        )
      )}
      <p className="text-sm text-muted">
        Im PDF steht auch der genehmigte Urlaub. Leg es dort auf, wo die Jugendlichen arbeiten, bei mehreren Filialen in jeder. Nach dem 18. Geburtstag oder dem Austritt bleiben die Angaben noch zwei Jahre, frühestens zwei Jahre nach der letzten Änderung werden sie gelöscht. Diese Seite sehen nur Admins.
      </p>
    </div>
  );
}
