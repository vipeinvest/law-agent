import Link from 'next/link';
import { getDb } from '@/db/client';
import { NIGHTS_A_YEAR } from '@/domain/night-work';
import { toISODate } from '@/domain/time';
import { requireSession } from '@/lib/auth';
import { departmentsOf, listDepartments } from '@/lib/departments';
import { nightWork } from '@/lib/night-work';
import { listUsers } from '@/lib/repo';
import { DepartmentTabs } from '@/components/DepartmentTabs';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';

export const dynamic = 'force-dynamic';

const nights = (n: number) => `${n} ${n === 1 ? 'Nacht' : 'Nächte'}`;

export default async function NightWorkPage({ searchParams }: { searchParams: { abt?: string } }) {
  const s = await requireSession('admin');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const year = Number(today.slice(0, 4));
  const everybody = await nightWork(db, s.org, today);
  const ids = new Set(everybody.map((p) => p.id));
  const users = (await listUsers(db, s.org.id)).filter((u) => ids.has(u.id));
  const { departments, department } = departmentsOf(await listDepartments(db, s.org.id), users, searchParams.abt);
  const people = everybody.filter((p) => !department || p.departmentId === department);
  const entitled = people.filter((p) => p.entitled);
  const parts = [
    { title: 'Anspruch auf die Untersuchung', list: entitled, id: 'night-entitled' },
    { title: `Weniger als ${NIGHTS_A_YEAR} Nächte`, list: people.filter((p) => !p.entitled), id: 'night-others' },
  ];
  return (
    <div className="space-y-4">
      <PageHeader title="Nachtarbeit" subtitle="Wer in vielen Nächten arbeitet, hat Anspruch auf eine kostenlose Gesundheitsuntersuchung (§ 12b AZG)" />
      <DepartmentTabs departments={departments} current={department} href={(id) => `/admin/nachtarbeit${id ? `?abt=${id}` : ''}`} />
      {!people.length ? (
        <Card>
          <EmptyState title="Niemand arbeitet nachts" text="Hier steht, wer zwischen 22 und 5 Uhr mindestens drei Stunden arbeitet, und in wie vielen Nächten." />
        </Card>
      ) : (
        parts.map(
          ({ title, list, id }) =>
            list.length > 0 && (
              <Card key={id} title={title} padded={false}>
                <ul className="divide-y divide-line" data-testid={id}>
                  {list.map((p) => (
                    <li key={p.id} className="p-4 flex flex-wrap items-start justify-between gap-x-3 gap-y-1 text-sm">
                      <div className="min-w-0 [overflow-wrap:anywhere]">
                        <Link href={`/admin/mitarbeiter/${p.id}`} className="font-semibold hover:underline">
                          {p.name}
                        </Link>
                        <p className="text-muted">
                          {year - 1}: {nights(p.before)}, {year}: {nights(p.now)}
                          {p.planned > 0 && ` und ${p.planned} im Dienstplan`}
                        </p>
                      </div>
                      {p.entitled && (
                        <span className="flex flex-wrap gap-1.5">
                          {p.entitled === 'planned' && <Badge tone="blue">ab der {NIGHTS_A_YEAR}. Nacht</Badge>}
                          <Badge tone="amber">{p.yearly ? 'jedes Jahr' : 'alle zwei Jahre'}</Badge>
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </Card>
            ),
        )
      )}
      <p className="text-sm text-muted">
        Eine Nacht zählt, wenn zwischen 22 und 5 Uhr mindestens drei Stunden gearbeitet wurden. Ab {NIGHTS_A_YEAR} Nächten im Kalenderjahr besteht der Anspruch, bei regelmäßiger Nachtarbeit auch mit weniger. Euer Kollektivvertrag kann eine andere Zahl nennen. Die
        Untersuchung ist vor Beginn der Nachtarbeit möglich und danach alle zwei Jahre, ab dem 50. Geburtstag oder nach zehn Jahren Nachtarbeit jedes Jahr. Sie ist freiwillig, aber die Betroffenen sollen davon wissen. Ob jemand dort war und mit welchem Ergebnis, speichert Fairhours nicht. Diese Seite sehen nur Admins.
      </p>
    </div>
  );
}
