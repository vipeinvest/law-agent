import clsx from 'clsx';
import { BellRing, CalendarDays, Clock, Coffee, Copy, Home, Building2, MapPin, Car, CalendarRange, Palmtree, Send, Square, UserRound } from 'lucide-react';
import type { ReactNode } from 'react';
import { Badge, SeverityBadge } from '@/components/ui';
import styles from './landing.module.css';

/*
 * Pieces of the real screens with an invented company. The figures of Lena Moser for October 2026 were calculated with
 * src/domain/rules.ts (default rules, 40 hours); keep them in step with the sheet, the approvals and the wage types.
 */

/** A picture of a screen: read out as one sentence, nothing in it can be clicked. */
function Screen({ label, className, children }: { label: string; className?: string; children: ReactNode }) {
  return (
    <figure className={clsx('min-w-0', className)}>
      <figcaption className="sr-only">{label}</figcaption>
      <div aria-hidden className="pointer-events-none select-none text-ink">
        {children}
      </div>
    </figure>
  );
}

export function PhoneClock() {
  const tabs = [
    { label: 'Heute', Icon: Clock },
    { label: 'Woche', Icon: CalendarDays },
    { label: 'Monat', Icon: CalendarRange },
    { label: 'Abwesenheit', Icon: Palmtree },
    { label: 'Profil', Icon: UserRound },
  ];
  return (
    <Screen className={styles.phoneBox} label="Fairhours am Handy: Die Uhr von Lena Moser läuft seit 07:02, abzüglich 30 Minuten Pause sind das 6 Stunden und 38 Minuten. Darunter die Tasten Stopp und Pause.">
      <div className={styles.phone}>
        <div className={styles.phoneScreen}>
          <div className="bg-card border-b border-line h-12 px-4 flex items-center gap-2">
            <span className="w-7 h-7 rounded-lg bg-brand text-brand-fg text-xs font-black flex items-center justify-center">T</span>
            <span className="text-sm font-bold tracking-tight">Tischlerei Holzer</span>
          </div>
          <div className="p-3 space-y-3">
            <div>
              <p className="text-xs text-muted">Montag, 19. Oktober 2026</p>
              <p className="text-xl font-bold tracking-tight">Hallo, Lena</p>
            </div>
            <div className="card p-4 ring-2 ring-brand/40">
              <div className="text-[11px] uppercase tracking-wide text-muted font-semibold">Läuft seit 07:02</div>
              <div className="text-5xl font-black tabular-nums tracking-tight mt-1">6:38:12</div>
              <div className="text-xs text-muted mt-1">Pausen 30 min</div>
              <div className="grid grid-cols-2 gap-2 mt-3">
                <span className="btn-danger">
                  <Square className="w-4 h-4" /> Stopp
                </span>
                <span className="btn-secondary">
                  <Coffee className="w-4 h-4" /> Pause
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 mt-3">
                {[
                  { label: 'Büro', Icon: Building2 },
                  { label: 'Telearbeit', Icon: Home },
                  { label: 'Außendienst', Icon: MapPin, on: true },
                  { label: 'Reisezeit', Icon: Car },
                ].map(({ label, Icon, on }) => (
                  <span key={label} className={clsx('btn btn-sm !px-2.5 !text-xs', on ? 'bg-brand-soft text-brand' : 'border border-line')}>
                    <Icon className="w-3.5 h-3.5" /> {label}
                  </span>
                ))}
              </div>
              <div className="input mt-2 flex items-center text-sm">2614 – Küche Lehner</div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="card py-3 px-3">
                <div className="text-xs text-muted font-semibold">Heute</div>
                <div className="text-lg font-bold tabular-nums mt-1">6:38 h</div>
                <div className="text-xs text-muted">Soll 8:00 h</div>
              </div>
              <div className="card py-3 px-3">
                <div className="text-xs text-muted font-semibold">Zeitkonto</div>
                <div className="text-lg font-bold tabular-nums mt-1 text-emerald-700">+4:20 h</div>
                <div className="text-xs text-muted">Stand gestern</div>
              </div>
            </div>
          </div>
          <div className="mt-auto grid grid-cols-5 bg-card border-t border-line text-[10px] font-medium text-muted">
            {tabs.map(({ label, Icon }, i) => (
              <span key={label} className={clsx('flex flex-col items-center gap-0.5 py-2 min-w-0', i === 0 && 'text-brand')}>
                <Icon className="w-5 h-5" />
                {label}
              </span>
            ))}
          </div>
        </div>
      </div>
    </Screen>
  );
}

interface SheetRow {
  day: string;
  from?: string;
  to?: string;
  pause?: string;
  net?: string;
  target: string;
  diff: string;
  kind: string;
  project?: string;
  /** number of the note that belongs to the row */
  note?: number;
  problem?: string;
}

const ROWS: SheetRow[] = [
  { day: 'Mo 19.10.', from: '07:02', to: '15:48', pause: '30', net: '8:16', target: '8:00', diff: '+0:16', kind: 'Außendienst', project: '2614 · Montage', note: 1 },
  { day: 'Di 20.10.', from: '06:55', to: '17:10', pause: '45', net: '9:30', target: '8:00', diff: '+1:30', kind: 'Außendienst', project: '2614 · Montage', note: 2 },
  { day: 'Mi 21.10.', from: '07:00', to: '13:20', net: '6:20', target: '8:00', diff: '-1:40', kind: 'Büro', project: '2617', note: 3, problem: '! Bei mehr als 6:00 h Arbeitszeit ist eine Ruhepause von mindestens 30 Minuten zu halten (erfasst: 0 min). (AZG § 11 Abs 1)' },
  { day: 'Do 22.10.', from: '07:04', to: '15:36', pause: '30', net: '8:02', target: '8:00', diff: '+0:02', kind: 'Büro', project: '2617' },
  { day: 'Fr 23.10.', from: '06:58', to: '15:30', pause: '30', net: '8:02', target: '8:00', diff: '+0:02', kind: 'Büro', project: '2617' },
  { day: 'Sa 24.10.', target: '0:00', diff: '', kind: '' },
  { day: 'So 25.10.', target: '0:00', diff: '', kind: '' },
  { day: 'Mo 26.10.', target: '8:00', diff: '0:00', kind: 'Nationalfeiertag', note: 4 },
  { day: 'Di 27.10.', from: '07:01', to: '15:35', pause: '30', net: '8:04', target: '8:00', diff: '+0:04', kind: 'Außendienst', project: '2621 · Aufmaß' },
  { day: 'Mi 28.10.', from: '06:57', to: '15:41', pause: '30', net: '8:14', target: '8:00', diff: '+0:14', kind: 'Außendienst', project: '2621 · Montage' },
  { day: 'Do 29.10.', from: '07:00', to: '15:30', pause: '30', net: '8:00', target: '8:00', diff: '0:00', kind: 'Büro', project: '2621' },
  { day: 'Fr 30.10.', target: '8:00', diff: '0:00', kind: 'Urlaub', note: 5 },
];

const TOTALS: Array<[string, string]> = [
  ['Sollstunden', '176:00'],
  ['Iststunden (inkl. Reisezeit)', '160:28'],
  ['Gutschriften (Feiertag/Urlaub/Krankenstand …)', '16:00'],
  ['Überstunden gesamt', '2:08'],
  ['Saldo Vormonat → Monatsende', '+4:20 → +4:48'],
];

const Mark = ({ n }: { n: number }) => <span className={styles.mark}>{n}</span>;

/** Part of the PDF that src/lib/export/journal-pdf.ts prints: same head, columns, messages and signature lines. */
export function TimeSheet() {
  return (
    <figure className={styles.sheet}>
      <div className={styles.sheetHead}>
        <span>Tischlerei Holzer</span>
        <span className={styles.wide}>Lena Moser · Arbeitszeitnachweis Oktober 2026</span>
      </div>
      <figcaption className={styles.sheetTitle}>Arbeitszeitnachweis Oktober 2026</figcaption>
      <dl className={styles.sheetInfo}>
        <div>
          <dt>Mitarbeiter:in</dt>
          <dd>Lena Moser</dd>
        </div>
        <div>
          <dt>Status</dt>
          <dd>Freigegeben</dd>
        </div>
        <div>
          <dt>Personalnummer</dt>
          <dd>004</dd>
        </div>
        <div>
          <dt>Wochenarbeitszeit (Vertrag)</dt>
          <dd>40:00 h</dd>
        </div>
      </dl>
      <table className={styles.days}>
        <thead>
          <tr>
            <th scope="col">Datum</th>
            <th scope="col">Beginn</th>
            <th scope="col">Ende</th>
            <th scope="col" className={styles.num}>Pause</th>
            <th scope="col" className={styles.num}>Netto</th>
            <th scope="col" className={clsx(styles.num, styles.wide)}>Soll</th>
            <th scope="col" className={styles.num}>Diff</th>
            <th scope="col" className={styles.wide}>Art / Ort</th>
            <th scope="col" className={styles.wide}>Projekt / Bemerkung</th>
          </tr>
        </thead>
        {ROWS.map((r) => (
          <tbody key={r.day} className={clsx((!r.from && r.kind !== 'Urlaub') && styles.free)}>
            <tr>
              <th scope="row">
                {r.note && <Mark n={r.note} />}
                {r.day}
              </th>
              {r.from ? (
                <>
                  <td>{r.from}</td>
                  <td>{r.to}</td>
                  <td className={styles.num}>{r.pause}</td>
                </>
              ) : (
                <td colSpan={3}>
                  <span className={styles.narrow}>{r.kind}</span>
                </td>
              )}
              <td className={styles.num}>{r.net}</td>
              <td className={clsx(styles.num, styles.wide)}>{r.target}</td>
              <td className={clsx(styles.num, r.diff.startsWith('+') && styles.plus, r.diff.startsWith('-') && styles.minus)}>{r.diff}</td>
              <td className={styles.wide}>{r.kind}</td>
              <td className={styles.wide}>{r.project}</td>
            </tr>
            {r.problem && (
              <tr className={styles.problem}>
                <td className={styles.wide} />
                <td colSpan={8}>{r.problem}</td>
              </tr>
            )}
          </tbody>
        ))}
      </table>
      <div className={styles.totals}>
        <p>
          <Mark n={6} />
          Monatssummen
        </p>
        <dl>
          {TOTALS.map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className={styles.signatures}>
        <span>Arbeitnehmer:in</span>
        <span>Arbeitgeber:in / Vorgesetzte:r</span>
      </div>
      <p className={styles.confirmed}>Elektronisch bestätigt durch Lena Moser am 02.11.2026, 07:14; freigegeben am 02.11.2026, 09:32 durch Andrea Holzer.</p>
    </figure>
  );
}

export function Approvals() {
  const handedIn = [
    { name: 'Lena Moser', sums: 'Ist 160:28 h · Soll 176:00 h · ÜSt 2:08 h · Saldo +4:48 h', flag: '1 Verstoß' },
    { name: 'Jakob Wimmer', sums: 'Ist 171:15 h · Soll 176:00 h · ÜSt 3:15 h · Saldo +5:45 h' },
    { name: 'Teresa Aigner', sums: 'Ist 84:00 h · Soll 88:00 h · ÜSt 0:00 h · Saldo +1:30 h' },
  ];
  return (
    <Screen label="Seite Freigaben: Drei Personen haben den Oktober eingereicht, bei Lena Moser steht ein Verstoß, zwei Monate sind ohne Auffälligkeiten. Bei Emir Hadžić fehlen an zwei Tagen Zeiten, daneben die Taste Erinnern.">
      <div className="card p-4 sm:p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-1">
          <span className="font-semibold">Eingereichte Monate (3)</span>
          <span className="btn-primary btn-sm">2 ohne Auffälligkeiten freigeben</span>
        </div>
        <div className="divide-y divide-line">
          {handedIn.map((p) => (
            <div key={p.name} className="py-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm">
              <div className="min-w-0">
                <div className="font-semibold">{p.name} · Oktober 2026</div>
                <div className="text-muted tabular-nums">{p.sums}</div>
                <div className="mt-1">{p.flag ? <Badge tone="red">{p.flag}</Badge> : <Badge tone="green">ohne Auffälligkeiten</Badge>}</div>
              </div>
              <span className="btn btn-sm border border-line hidden sm:inline-flex">Prüfen</span>
            </div>
          ))}
        </div>
      </div>
      <div className="card p-4 sm:p-5 mt-4">
        <span className="font-semibold">Noch nicht eingereicht: Oktober 2026 (1)</span>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-2 text-sm">
          <span>
            <span className="font-medium">Emir Hadžić</span> <span className="text-muted">· Ist 152:20 h · keine Verstöße · 2 Tage ohne Zeiten</span>
          </span>
          <span className="btn-ghost btn-sm border border-line">
            <BellRing className="w-4 h-4" /> Erinnern
          </span>
        </div>
      </div>
    </Screen>
  );
}

const WAGES: Array<[string, string, string, string, string, 'Stunden' | 'Tage']> = [
  ['004', 'Lena Moser', '1000', 'Normalstunden', '158,33', 'Stunden'],
  ['004', 'Lena Moser', '1100', 'Überstunden 50 %', '2,13', 'Stunden'],
  ['004', 'Lena Moser', '2000', 'Urlaub', '1', 'Tage'],
  ['004', 'Lena Moser', '2700', 'Feiertag (bezahlt)', '1', 'Tage'],
  ['004', 'Lena Moser', '9000', 'Zeitkonto Saldo Monatsende', '4,8', 'Stunden'],
  ['007', 'Jakob Wimmer', '1000', 'Normalstunden', '168', 'Stunden'],
  ['007', 'Jakob Wimmer', '1100', 'Überstunden 50 %', '3,25', 'Stunden'],
  ['007', 'Jakob Wimmer', '2700', 'Feiertag (bezahlt)', '1', 'Tage'],
];

/** Sheet "Lohnarten-Import" of the workbook from src/lib/export/payroll-xlsx.ts. */
export function WageSheet() {
  return (
    <figure className={styles.workbook}>
      <figcaption className={styles.fileName}>Lohnverrechnung_Tischlerei_Holzer_2026-10.xlsx</figcaption>
      <table>
        <thead>
          <tr>
            <th scope="col" className={styles.wide}>Personalnr</th>
            <th scope="col" className={styles.wide}>Name</th>
            <th scope="col" className={styles.wide}>Abrechnungsmonat</th>
            <th scope="col">Lohnart</th>
            <th scope="col">Bezeichnung</th>
            <th scope="col" className={styles.num}>Menge</th>
            <th scope="col">Einheit</th>
          </tr>
        </thead>
        <tbody>
          {WAGES.map(([no, name, code, label, qty, unit]) => (
            <tr key={no + code} className={clsx(no !== '004' && styles.wideRow)}>
              <td className={styles.wide}>{no}</td>
              <td className={styles.wide}>{name}</td>
              <td className={styles.wide}>2026-10</td>
              <td>{code}</td>
              <td>{label}</td>
              <td className={styles.num}>{qty}</td>
              <td>{unit}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className={styles.tabs} aria-hidden>
        <span>Lohnverrechnung</span>
        <span className={styles.tabOn}>Lohnarten-Import</span>
        <span>Tage</span>
        <span>Buchungen</span>
      </div>
    </figure>
  );
}

type Cell = { from: string; to: string; hours: string; draft?: true } | 'Urlaub';
const early: Cell = { from: '07:00', to: '15:30', hours: '8:00' };
const PLAN: Array<{ name: string; contract: string; sum: string; days: Cell[] }> = [
  { name: 'Lena Moser', contract: '40:00', sum: '40:00', days: [early, early, early, early, early] },
  { name: 'Jakob Wimmer', contract: '40:00', sum: '24:00', days: [early, early, early, 'Urlaub', 'Urlaub'] },
  {
    name: 'Emir Hadžić',
    contract: '40:00',
    sum: '40:30',
    days: [early, { from: '12:00', to: '21:00', hours: '8:30', draft: true }, { from: '06:30', to: '15:00', hours: '8:00', draft: true }, early, early],
  },
];

export function WeekPlan() {
  return (
    <Screen label="Dienstplan der Woche ab 9. November 2026 mit Schichten für drei Personen. Die Prüfung meldet bei Emir Hadžić nur 9 Stunden 30 Minuten Ruhezeit zwischen Dienstag und Mittwoch.">
      <div className="flex flex-wrap gap-2">
        <span className="btn-ghost btn-sm border border-line">
          <Copy className="w-4 h-4" /> Vorwoche kopieren
        </span>
        <span className="btn-secondary btn-sm">AZG-Prüfung</span>
        <span className="btn-primary btn-sm">
          <Send className="w-4 h-4" /> Veröffentlichen & informieren
        </span>
      </div>
      <div className="card p-4 mt-4 text-sm">
        <span className="font-semibold">AZG-Prüfung des Plans</span>
        <div className="flex items-start gap-2 mt-2">
          <SeverityBadge severity="error" />
          <span>
            <strong>Emir Hadžić</strong> 11.11.: Nur 9:30 h Ruhezeit seit dem Vortag (mindestens 11:00 h). <span className="text-muted">(AZG § 12 Abs 1)</span>
          </span>
        </div>
      </div>
      <div className="card mt-4 overflow-hidden">
        <table className="table table-fixed">
          <thead>
            <tr>
              <th className="w-[84px] sm:w-32">
                <span className="hidden sm:inline">Mitarbeiter:in</span>
              </th>
              {['Mo 09.11.', 'Di 10.11.', 'Mi 11.11.', 'Do 12.11.', 'Fr 13.11.'].map((d, i) => (
                <th key={d} className={clsx('!text-center', i > 2 && 'hidden md:table-cell')}>
                  {d}
                </th>
              ))}
              <th className="!text-right w-[76px] hidden xl:table-cell">Σ</th>
            </tr>
          </thead>
          <tbody>
            {PLAN.map((p) => (
              <tr key={p.name}>
                <td>
                  <div className="font-medium leading-tight">{p.name}</div>
                  <div className="text-xs text-muted">Vertrag {p.contract} h</div>
                </td>
                {p.days.map((c, i) => (
                  <td key={i} className={clsx('!p-1', i > 2 && 'hidden md:table-cell')}>
                    {c === 'Urlaub' ? (
                      <div className="rounded-lg px-1.5 py-1 text-xs border bg-sky-100 border-sky-200 text-sky-900 font-semibold">Urlaub</div>
                    ) : (
                      <div className={clsx('rounded-lg px-1.5 py-1 text-xs border', c.draft ? 'bg-amber-50 border-amber-200 text-amber-900' : 'bg-brand-soft border-brand/30 text-brand')}>
                        <div className="font-semibold tabular-nums tracking-tight md:whitespace-nowrap md:text-[11px] xl:text-xs">
                          {c.from}–{c.to}
                        </div>
                        <div>{c.hours} h</div>
                      </div>
                    )}
                  </td>
                ))}
                <td className="text-right tabular-nums font-medium whitespace-nowrap hidden xl:table-cell">{p.sum} h</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Screen>
  );
}
