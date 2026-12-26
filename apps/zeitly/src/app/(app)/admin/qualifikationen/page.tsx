import Link from 'next/link';
import { getDb } from '@/db/client';
import { addDays, toISODate } from '@/domain/time';
import { hasRole, requireSession } from '@/lib/auth';
import { fmtDate } from '@/lib/format';
import { heldBy, listQualifications, SOON_DAYS } from '@/lib/qualifications';
import { visibleUsers } from '@/lib/repo';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { QualificationButton } from './QualificationButton';

export const dynamic = 'force-dynamic';

export default async function QualificationsPage() {
  const s = await requireSession('manager');
  const db = await getDb();
  const today = toISODate(new Date(), s.org.time_zone);
  const soon = addDays(today, SOON_DAYS);
  const all = await listQualifications(db, s.org.id);
  const people = (await visibleUsers(db, s.user)).filter((u) => u.role !== 'payroll').map((u) => ({ id: u.id, name: u.name }));
  const held = await heldBy(db, s.org.id, people.map((p) => p.id));
  const isAdmin = hasRole(s.user, 'admin');
  const add = <QualificationButton people={people} held={{}} isAdmin={isAdmin} primary={!all.length} />;
  return (
    <div className="space-y-4">
      <PageHeader title="Qualifikationen" subtitle="Wer was darf und wie lange es gilt" action={all.length ? add : undefined} />
      {!all.length ? (
        <Card>
          <EmptyState title="Noch keine Qualifikation" text="Leg zum Beispiel „Staplerschein“ oder „Erste Hilfe“ an und hak an, wer sie hat. Im Dienstplan sagst du dann bei einer Schicht, was sie braucht. Fairhours warnt, wenn es jemandem fehlt oder abgelaufen ist, und schlägt beim Ersatz nur passende Leute vor." action={add} />
        </Card>
      ) : (
        <>
          <Card padded={false}>
            <ul className="divide-y divide-line" data-testid="qualifications">
              {all.map((q) => {
                const have = people.filter((p) => held[p.id] && q.id in held[p.id]).map((p) => ({ ...p, until: held[p.id][q.id] }));
                // what needs somebody to act comes first
                have.sort((a, b) => (a.until && a.until <= soon ? a.until : '9999').localeCompare(b.until && b.until <= soon ? b.until : '9999'));
                return (
                  <li key={q.id} className="p-4 flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <h2 className="font-semibold [overflow-wrap:anywhere]">{q.name}</h2>
                      {have.length ? (
                        <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
                          {have.map((p) => (
                            <li key={p.id} className="[overflow-wrap:anywhere]">
                              {p.name}
                              {p.until && (p.until <= soon ? <Badge tone={p.until < today ? 'red' : 'amber'} className="ml-1.5">{p.until < today ? 'abgelaufen am' : 'bis'} {fmtDate(p.until)}</Badge> : <span className="text-muted"> bis {fmtDate(p.until)}</span>)}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-sm text-muted mt-1">{isAdmin ? 'Noch niemand eingetragen' : 'In deinem Team niemand eingetragen'}</p>
                      )}
                    </div>
                    <QualificationButton people={people} held={Object.fromEntries(have.map((p) => [p.id, p.until]))} edit={q} isAdmin={isAdmin} />
                  </li>
                );
              })}
            </ul>
          </Card>
          <p className="text-sm text-muted">
            Was eine Schicht braucht, wählst du im <Link className="underline" href="/admin/dienstplan">Dienstplan</Link> bei der Schicht oder in der Vorlage. Läuft etwas in den nächsten {SOON_DAYS} Tagen ab, steht es auf der Teamseite, und die Person und ihre Führungskraft bekommen einmal eine E-Mail. Jede Person sieht ihre eigenen Einträge im Profil.
          </p>
        </>
      )}
    </div>
  );
}
