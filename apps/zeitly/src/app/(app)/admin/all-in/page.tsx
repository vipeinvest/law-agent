import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getDb } from '@/db/client';
import { EXTRA_PERCENT, hourOf } from '@/domain/all-in';
import { fmtAmount } from '@/domain/pay-items';
import { toISODate } from '@/domain/time';
import { allInYear, type AllInPerson } from '@/lib/all-in';
import { requireSession } from '@/lib/auth';
import { fmtDate, fmtH, fmtMonth, fmtNumber } from '@/lib/format';
import { seesPayItems } from '@/lib/pay-items';
import { Badge, Card, EmptyState, PageHeader } from '@/components/ui';
import { PayTermsButton } from './PayTermsButton';

export const dynamic = 'force-dynamic';

const euro = (n: number) => fmtAmount(n, 'eur');
const monthOf = (m: string) => fmtMonth(Number(m.slice(0, 4)), Number(m.slice(5)));

/** "Jänner 2025 bis März 2025, Juni 2025" */
function spans(months: string[]): string {
  const at = (m: string) => Number(m.slice(5));
  const runs = months.reduce<string[][]>((r, m) => (r.length && at(m) === at(r[r.length - 1].at(-1)!) + 1 ? [...r.slice(0, -1), [...r[r.length - 1], m]] : [...r, [m]]), []);
  return runs.map((r) => (r.length > 1 ? `${monthOf(r[0])} bis ${monthOf(r.at(-1)!)}` : monthOf(r[0]))).join(', ');
}

function Notes({ p }: { p: AllInPerson }) {
  return (
    <>
      <p className="text-muted">
        {p.hours.ot50 + p.hours.ot100 + p.hours.extra + p.hours.plain
          ? [p.hours.ot50 && `${fmtH(p.hours.ot50)} Überstunden mit 50 %`, p.hours.ot100 && `${fmtH(p.hours.ot100)} mit 100 %`, p.hours.extra && `${fmtH(p.hours.extra)} Mehrarbeit`, p.hours.plain && `${fmtH(p.hours.plain)} Mehrarbeit ohne Zuschlag`].filter(Boolean).join(', ')
          : 'Keine Überstunden erfasst'}
        {p.last && !p.missing.length && `. Eine Stunde ohne Zuschlag kostet ${p.terms.length > 1 ? 'zuletzt ' : ''}${euro(hourOf(p.last))}${(p.last.part ?? 1) < 1 ? ` (Teilzeit, ${fmtNumber(Math.round(p.last.part! * 1000) / 10)} % der Vollzeit)` : ''}.`}
      </p>
      {p.empty.length > 0 && <p>Ohne Aufzeichnungen und deshalb nicht gerechnet: {spans(p.empty)}. Prüfe diese Zeit selbst.</p>}
      {p.until && <p>Gerechnet bis {fmtDate(p.until)}: Danach gibt es keine Aufzeichnungen. Hat das Dienstverhältnis länger gedauert, trag bei der Person den letzten Tag ein.</p>}
      {p.settled > 0 && <p>{fmtH(p.settled)} Zeitausgleich oder ausbezahltes Guthaben sind nicht abgezogen. Überstunden, die damit schon abgegolten sind, zählen nicht mehr.</p>}
      {p.flex && <p className="text-muted">Gleitzeit: Guthaben, das am Ende der Gleitzeitperiode nicht übertragbar ist, zählt hier nicht mit. Es kann ebenfalls Überstunden sein.</p>}
    </>
  );
}

function Result({ p }: { p: AllInPerson }) {
  if (p.nothing) return <p className="text-muted">In der Zeit mit All-in gibt es in diesem Jahr keine Aufzeichnungen.</p>;
  if (p.changed && p.changed === p.missing[0]) return <p className="text-muted">Ab {monthOf(p.changed)} gelten andere Wochenstunden. Trag das Gehalt dafür ein, dann rechnet Fairhours weiter.</p>;
  if (p.missing.length) return <p className="text-muted">{p.terms.length ? `Für ${p.missing.length === 1 ? 'einen Monat' : `${p.missing.length} Monate`} fehlt noch das Gehalt, zuerst ${monthOf(p.missing[0])}.` : 'Trag das Gehalt ein, dann rechnet Fairhours, ob es reicht.'}</p>;
  const short = Math.round((p.worth - p.room) * 100) / 100;
  return (
    <>
      <p>
        {short > 0 ? <Badge tone="red">nicht gedeckt</Badge> : p.outlook ? <Badge tone="amber">wird knapp</Badge> : <Badge tone="green">gedeckt</Badge>}{' '}
        {short > 0 ? (
          <>
            Es fehlen <strong>{euro(short)}</strong> brutto.
          </>
        ) : p.over ? (
          `Es bleiben ${euro(p.room - p.worth)}.`
        ) : (
          <>
            Bis Jahresende haben noch <strong>{fmtH(p.free)} Überstunden</strong> Platz.
          </>
        )}
      </p>
      {!p.over && p.outlook > 0 && <p>{short > 0 ? 'Geht es so weiter' : 'Bleibt es bei diesem Tempo'}, fehlen am Jahresende etwa {euro(p.outlook)}.</p>}
      <p className="text-muted">
        Überstunden im Wert von {euro(p.worth)}, dafür sind {p.over ? 'im Jahr' : 'im ganzen Jahr'} {euro(p.room)} im Gehalt.
      </p>
    </>
  );
}

export default async function AllInPage({ searchParams }: { searchParams: { jahr?: string } }) {
  const s = await requireSession();
  if (!seesPayItems(s.user)) redirect('/admin');
  const now = Number(toISODate(new Date(), s.org.time_zone).slice(0, 4));
  const years = [now, now - 1, now - 2];
  const year = years.includes(Number(searchParams.jahr)) ? Number(searchParams.jahr) : now;
  const { people, untimed, former } = await allInYear(await getDb(), s, year);
  // most people of a company fall under the same collective agreement
  const divider = people.flatMap((p) => p.terms.map((t) => t.divider)).at(-1) ?? null;
  return (
    <div className="space-y-4">
      <PageHeader title="All-in prüfen" subtitle="Deckt das Gehalt die geleisteten Überstunden?" />
      <nav aria-label="Jahr" className="flex gap-2 no-print">
        {years.map((y) => (
          <Link key={y} href={`/admin/all-in?jahr=${y}`} aria-current={y === year ? 'page' : undefined} className={`btn-sm ${y === year ? 'btn-primary' : 'btn-secondary'}`}>
            {y}
          </Link>
        ))}
      </nav>
      <Card title={`Jahr ${year}`} padded={false}>
        {people.length ? (
          <ul className="divide-y divide-line" data-testid="all-in">
            {people.map((p) => (
              <li key={p.userId} className="flex flex-wrap items-start justify-between gap-3 p-4 text-sm">
                <div className="min-w-0 space-y-1 [overflow-wrap:anywhere]">
                  <p className="font-semibold">{p.name}</p>
                  <Result p={p} />
                  {!p.nothing && <Notes p={p} />}
                </div>
                <PayTermsButton key={JSON.stringify(p.terms)} person={{ id: p.userId, name: p.name }} terms={p.terms} since={p.since} missing={p.missing.length > 0} divider={divider} parts={p.parts} />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title="Niemand mit All-in" text={`${year} hat niemand${untimed.length ? ', der Zeiten aufzeichnet,' : ''} einen Vertrag mit All-in oder Überstundenpauschale. Das Häkchen dafür steht bei der Person unter „Stammdaten“.`} />
        )}
      </Card>
      {untimed.length > 0 && <p className="text-sm text-muted">All-in, aber ohne Zeiterfassung und deshalb nicht prüfbar: {untimed.join(', ')}</p>}
      {former.length > 0 && (
        <Card title="Nicht mehr mit All-in">
          <p className="text-sm text-muted mb-2">Hier ist noch ein Gehalt eingetragen, das niemand mehr braucht. Du kannst es löschen.</p>
          <ul className="divide-y divide-line text-sm">
            {former.map((p) => (
              <li key={p.userId} className="flex flex-wrap items-center justify-between gap-3 py-2">
                <span className="min-w-0 [overflow-wrap:anywhere]">{p.name}</span>
                <PayTermsButton key={JSON.stringify(p.terms)} person={{ id: p.userId, name: p.name }} terms={p.terms} since={p.terms[0].from} missing={false} divider={divider} parts={p.parts} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      <Card title="So rechnet Fairhours">
        <ul className="list-disc pl-5 space-y-1 text-sm text-muted">
          <li>Was über dem Grundgehalt liegt, steht den Überstunden des Jahres gegenüber. Reicht es nicht, ist die Differenz nachzuzahlen. Geprüft wird das Kalenderjahr, wenn im Vertrag nichts anderes steht.</li>
          <li>Eine Stunde ist das Grundgehalt geteilt durch den Überstundenteiler, dazu kommen 50 oder 100 % Zuschlag, bei Mehrarbeit {EXTRA_PERCENT} %. Mehrarbeit, für die laut Einstellungen kein oder ein kleinerer Zuschlag gilt, zählt ohne Zuschlag. Bei Teilzeit gilt der Teiler anteilig.</li>
          <li>Unbezahlte Tage wie eine Karenz sind abgezogen. Ein gekürztes Gehalt bei langem Krankenstand kennt Fairhours nicht.</li>
          <li>Gerechnet wird mit zwölf Gehältern. Höhere Zuschläge, Zulagen und Prämien sind nicht dabei. Vergleiche die Werte mit eurem Kollektivvertrag oder gib sie der Lohnverrechnung.</li>
          <li>Stunden über 10 am Tag oder 50 in der Woche rechnet Fairhours mit. Ob euer All-in sie umfasst, hängt vom Wortlaut des Vertrags ab, vor allem wenn er von vor September 2018 ist.</li>
          <li>Gilt bei euch ein anderer Zeitraum, etwa ein Jahr ab dem Eintritt, passt das Ergebnis nicht.</li>
          <li>Die Gehälter sehen nur Admins und die Lohnverrechnung. Die Person selbst findet sie in ihrer Datenauskunft.</li>
        </ul>
      </Card>
    </div>
  );
}
