import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { ILLNESS_WAIT, SUBSIDY_DAYS, SUBSIDY_SMALL, SUBSIDY_STAFF } from '@/domain/sick-leave';
import { toISODate } from '@/domain/time';
import { isAdmin, requireSession } from '@/lib/auth';
import { fmtDate, fmtNumber, fmtRange } from '@/lib/format';
import { seesPayItems } from '@/lib/pay-items';
import { subsidyList, toClaim, type SubsidyCase } from '@/lib/sick-subsidy';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { ClaimButtons } from './ClaimButtons';

export const dynamic = 'force-dynamic';

const people = (n: number) => fmtNumber(Math.round(n * 10) / 10);

export default async function SubsidyPage() {
  const s = await requireSession();
  if (!seesPayItems(s.user)) redirect('/admin');
  const { cases, gone, staff } = await subsidyList(await getDb(), s.org, toISODate(new Date(), s.org.time_zone));
  const open = toClaim(cases);
  const small = cases.filter((c) => c.staff <= SUBSIDY_STAFF);
  const of = (...states: Array<SubsidyCase['state']>) => small.filter((c) => states.includes(c.state));
  const tooMany = cases.filter((c) => c.staff > SUBSIDY_STAFF);
  const item = (c: SubsidyCase) => {
    const marked = c.state === 'claimed' || c.state === 'skipped';
    return (
      <li key={`${c.userId}-${c.from}`} className="p-4 text-sm space-y-2">
        <div className="[overflow-wrap:anywhere]">
          {isAdmin(s.user) ? (
            <Link href={`/admin/mitarbeiter/${c.userId}`} className="font-semibold hover:underline">
              {c.name}
            </Link>
          ) : (
            <span className="font-semibold">{c.name}</span>
          )}
          <p>
            Krankenstand {fmtRange(c.from, c.to)}, {c.days} Tage{' '}
            {c.state === 'claimed' && <Badge tone="green">beantragt</Badge>}
            {c.state === 'skipped' && <Badge tone="gray">wird nicht beantragt</Badge>}
          </p>
          {c.state === 'check' && (
            <p className="text-amber-800">
              {c.marks.map((m) => `Für ${fmtRange(m.from, m.to)} ist vermerkt: ${m.status === 'claimed' ? 'beantragt' : 'wird nicht beantragt'}.`).join(' ')} Seither hat sich der Krankenstand geändert. Bitte prüfen, ob noch etwas zu beantragen ist.
            </p>
          )}
          {!marked && c.days > ILLNESS_WAIT && (
            <p className="text-muted">{c.subsidy ? `Zuschuss für höchstens ${c.subsidy} ${c.subsidy === 1 ? 'Tag' : 'Tage'} bei Krankheit.` : `Bei Krankheit gehen die ${SUBSIDY_DAYS} Tage dieses Arbeitsjahres schon für andere Krankenstände auf, wenn sie beantragt werden.`}</p>
          )}
          {!marked && <p className="text-muted">Beantragen bis {fmtDate(c.deadline)}.</p>}
          {c.gap && <p className="text-amber-800">In mehreren Teilen gemeldet, dazwischen liegen freie Tage. Der Krankenstand muss durchgehend bestätigt sein.</p>}
          {c.staff > SUBSIDY_STAFF && <p className="text-muted">Im Jahr davor laut Fairhours im Schnitt {people(c.staff)} Beschäftigte.</p>}
        </div>
        <ClaimButtons key={`${c.state}-${c.to}`} item={c} />
      </li>
    );
  };
  return (
    <div className="space-y-4">
      <PageHeader title="Zuschuss der AUVA bei Krankenstand" subtitle={`Betriebe mit höchstens ${SUBSIDY_STAFF} Beschäftigten bekommen einen Teil des Entgelts zurück (§ 53b ASVG)`} />
      {gone.length > 0 && (
        <Card title="Beantragt, aber nicht mehr eingetragen" padded={false}>
          <p className="px-4 pt-3 text-sm text-muted">Diese Krankenstände wurden gelöscht oder verschoben. Bitte prüfen, ob der Antrag noch stimmt.</p>
          <ul className="divide-y divide-line">
            {gone.map((g) => (
              <li key={`${g.userId}-${g.from}`} className="p-4 text-sm space-y-2">
                <p className="[overflow-wrap:anywhere]">
                  <span className="font-semibold">{g.name}</span> · {fmtRange(g.from, g.to)}
                </p>
                <ClaimButtons item={{ ...g, state: 'claimed' }} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="Noch nicht beantragt" padded={false}>
        {open.length ? (
          <ul className="divide-y divide-line" data-testid="subsidy-open">
            {open.map(item)}
          </ul>
        ) : (
          <EmptyState title="Nichts offen" text={`Hier stehen beendete Krankenstände der letzten drei Jahre, die länger als ${ILLNESS_WAIT} Tage gedauert haben und noch nicht erledigt sind.`} />
        )}
      </Card>
      {of('running').length > 0 && (
        <Card title="Läuft noch" padded={false}>
          <p className="px-4 pt-3 text-sm text-muted">Beantragen könnt ihr, sobald ihr kein Entgelt mehr weiterzahlt. Bei langen Krankenständen ist das oft vor dem Ende.</p>
          <ul className="divide-y divide-line">{of('running').map(item)}</ul>
        </Card>
      )}
      {of('short').length > 0 && (
        <details className="card">
          <summary className="p-4 font-semibold cursor-pointer">Vier bis zehn Tage: nur nach einem Unfall ({of('short').length})</summary>
          <p className="px-4 text-sm text-muted">Nach einem Unfall gibt es den Zuschuss ab dem ersten Tag, wenn die Person länger als drei Tage ausgefallen ist. Warum jemand krank war, weiß Fairhours nicht.</p>
          <ul className="divide-y divide-line">{of('short').map(item)}</ul>
        </details>
      )}
      {tooMany.length > 0 && (
        <details className="card">
          <summary className="p-4 font-semibold cursor-pointer">Zu viele Beschäftigte im Jahr davor ({tooMany.length})</summary>
          <p className="px-4 text-sm text-muted">Den Zuschuss gibt es bis {SUBSIDY_STAFF} Beschäftigte. Es zählt der Schnitt im Jahr vor dem Krankenstand. Seid ihr knapp darüber, fragt bei der AUVA nach, wer mitzählt.</p>
          <ul className="divide-y divide-line">{tooMany.map(item)}</ul>
        </details>
      )}
      {of('claimed', 'skipped').length > 0 && (
        <details className="card">
          <summary className="p-4 font-semibold cursor-pointer">Erledigt ({of('claimed', 'skipped').length})</summary>
          <ul className="divide-y divide-line">{of('claimed', 'skipped').map(item)}</ul>
        </details>
      )}
      <Card title="So funktioniert es">
        <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
          <li>Bei Krankheit gibt es den Zuschuss ab dem elften Tag, nach einem Unfall ab dem ersten, je Person höchstens für {SUBSIDY_DAYS} Kalendertage im Arbeitsjahr und nur für Tage, an denen ihr das Entgelt weiterbezahlt habt.</li>
          <li>Das Arbeitsjahr zählt Fairhours ab dem Eintritt. Gilt bei euch laut Kollektivvertrag oder Betriebsvereinbarung das Kalenderjahr, können es andere Tage sein.</li>
          <li>
            Er beträgt 50 % des weiterbezahlten Entgelts, in Betrieben bis {SUBSIDY_SMALL} Beschäftigte 75 %, dazu kommt ein Zuschlag für die Sonderzahlungen. Es gibt eine Obergrenze je Tag.
          </li>
          <li>In den letzten zwölf Monaten waren es laut Fairhours im Schnitt {people(staff)} Beschäftigte, ohne Inhaber:innen und Lohnverrechnung. Die AUVA zählt manche nicht mit, etwa Personen in Karenz.</li>
          <li>Den Antrag stellt meist die Lohnverrechnung über ELDA, nach dem Ende der Entgeltfortzahlung und innerhalb von drei Jahren ab ihrem Beginn. Fairhours schickt nichts an die AUVA.</li>
          <li>Voraussetzung ist, dass die Person bei der AUVA unfallversichert ist. Ob der Zuschuss zusteht, entscheidet die AUVA.</li>
        </ul>
      </Card>
    </div>
  );
}
