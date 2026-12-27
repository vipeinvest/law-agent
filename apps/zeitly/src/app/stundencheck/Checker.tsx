'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { ReadSheet } from '@/domain/read-timesheet';
import { quoted, UNANSWERED, type ListAnswers } from '@/domain/person-keys';
import type { CheckedDay, CheckedPerson, CheckFinding } from '@/domain/timesheet-check';
import { fmtDate, fmtH } from '@/lib/format';
import { readFiles } from '@/lib/read-files';
import { remember } from '@/lib/tab-memory';
import frame from '@/components/landing/landing.module.css';
import styles from './check.module.css';

const EXAMPLE = `Tischlerei Holzer, Lena Berger
Datum\tTag\tBeginn\tEnde\tPause
02.11.2026\tMo\t07:00\t16:00\t00:30
03.11.2026\tDi\t07:00\t14:30\t
04.11.2026\tMi\t07:00\t20:15\t00:45
05.11.2026\tDo\t06:00\t15:00\t00:30
06.11.2026\tFr\t07:00\t13:00\t
09.11.2026\tMo\t07:00\t16:30\t00:30
10.11.2026\tDi\t07:00\t16:00\t00:30
11.11.2026\tMi\t07:00\t21:00\t01:00
12.11.2026\tDo\t07:30\t16:00\t00:15
13.11.2026\tFr\t07:00\t12:00\t`;

const LINES = 20_000;

/** What was checked, in the order of the list below the headline. */
const RULES: Array<{ codes: string[]; title: string; law: string }> = [
  { codes: ['BREAK_MISSING'], title: 'Pause zu kurz oder nicht aufgeschrieben', law: 'AZG § 11' },
  { codes: ['REST_TOO_SHORT'], title: 'Zu wenig Ruhe zwischen zwei Diensten', law: 'AZG § 12' },
  { codes: ['DAILY_MAX_EXCEEDED'], title: 'Mehr als 12 Stunden am Tag', law: 'AZG § 9' },
  { codes: ['WEEKLY_MAX_EXCEEDED', 'AVG_17W_EXCEEDED'], title: 'Zu viele Stunden in der Woche', law: 'AZG § 9' },
  { codes: ['WEEKEND_REST_SHORT'], title: 'Keine 36 Stunden Ruhe am Stück', law: 'ARG §§ 3, 4' },
  { codes: ['ENTRY_OVERLAP'], title: 'Zeilen, die sich überschneiden', law: 'AZG § 26' },
  { codes: ['SUNDAY_WORK'], title: 'Arbeit am Sonntag', law: 'ARG §§ 3, 10' },
  { codes: ['SATURDAY_LATE'], title: 'Arbeit am Samstag nach 13 Uhr', law: 'ARG § 3' },
  { codes: ['HOLIDAY_WORK'], title: 'Arbeit am Feiertag', law: 'ARG §§ 7, 9' },
];

const days = (n: number) => `${n} ${n === 1 ? 'Tag' : 'Tage'}`;
const breaches = (list: CheckFinding[]) => list.filter((f) => f.breach).length;
const at = (t: string) => Number(t.slice(0, 2)) + Number(t.slice(3)) / 60;

interface Result {
  read: ReadSheet;
  people: CheckedPerson[];
}

const OFFLINE = 'Das hat nicht geklappt. Prüfe die Internetverbindung und versuche es noch einmal.';

export function Checker({ trialDays }: { trialDays: number }) {
  const [text, setText] = useState('');
  const [weekend, setWeekend] = useState(false);
  const [month, setMonth] = useState('');
  const [answers, setAnswers] = useState(UNANSWERED);
  const [result, setResult] = useState<Result | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const outcome = useRef<HTMLElement>(null);
  /** The list now in the field: a check of an earlier one that ends later says nothing about it. */
  const latest = useRef('');

  async function check(list: string, onWeekends = weekend, inMonth = month, said = answers) {
    setError(null);
    if (!list.trim()) return setError('Füge zuerst eine Liste ein, oder sieh dir das Beispiel an.');
    if (list.split('\n').length > LINES) return setError(`Höchstens ${LINES.toLocaleString('de-AT')} Zeilen auf einmal. Teile die Liste bitte auf.`);
    latest.current = list;
    setBusy(true);
    const code = await Promise.all([import('@/domain/read-timesheet'), import('@/domain/timesheet-check')]).catch(() => null);
    // a long list takes a moment: first the page shows that something happens
    await new Promise((done) => setTimeout(done, 20));
    setBusy(false);
    if (latest.current !== list) return;
    if (!code) return setError(OFFLINE);
    try {
      const read = code[0].readTimesheet(list, new Date().toLocaleDateString('sv-SE'), inMonth || null, said.people);
      setResult({ read, people: read.maybe.length || (read.mixed && !said.one) ? [] : code[1].checkTimesheet(read, onWeekends) });
    } catch {
      setResult(null);
      setError('Diese Liste lässt sich nicht lesen. Kopiere nur die Zeilen mit Datum, Beginn, Ende und Pause.');
    }
  }

  function answer(more: Partial<ListAnswers>) {
    const said = { ...answers, ...more };
    setAnswers(said);
    void check(text, weekend, month, said);
  }

  /** The files stay in the browser: their text goes into the field, where one can see it. */
  async function take(files: File[]) {
    if (!files.length) return;
    change('');
    setBusy(true);
    const got = await readFiles(files, new Date().toLocaleDateString('sv-SE'));
    setBusy(false);
    if (!got) return setError(OFFLINE);
    change(got.text);
    if (got.text) await check(got.text, weekend, '', UNANSWERED);
    if (got.error) setError(got.error);
  }

  /** Another list: neither the result nor the month of the one before is about it. */
  function change(list: string) {
    latest.current = list;
    setText(list);
    setMonth('');
    setAnswers(UNANSWERED);
    setResult(null);
    setError(null);
  }

  /** A list of the visitor, not the example, with something to take along. */
  const mine = text !== EXAMPLE && text.length < 2_000_000 && !!result?.people.length; // more does not fit into the memory of a tab

  useEffect(() => {
    if (result) heading.current?.focus();
  }, [result]);

  // on paper nobody can open what is folded, however printing was started
  useEffect(() => {
    let folded: HTMLDetailsElement[] = [];
    const unfold = () => {
      folded = Array.from(outcome.current?.querySelectorAll<HTMLDetailsElement>('details:not([open])') ?? []);
      folded.forEach((d) => (d.open = true));
    };
    const fold = () => folded.forEach((d) => (d.open = false));
    window.addEventListener('beforeprint', unfold);
    window.addEventListener('afterprint', fold);
    return () => {
      window.removeEventListener('beforeprint', unfold);
      window.removeEventListener('afterprint', fold);
    };
  }, []);

  return (
    <>
      <section className={styles.top}>
        <div className={frame.inner}>
          <h1>Hält deine Stundenliste dem Arbeitszeitgesetz stand?</h1>
          <p className={styles.intro}>Füge eine Liste aus Excel ein oder wähle die Datei. Du siehst sofort, wo eine Pause fehlt, die Ruhezeit zu kurz oder ein Tag zu lang ist.</p>
          <form
            className={styles.form}
            onSubmit={(e) => {
              e.preventDefault();
              setAnswers(UNANSWERED); // whoever has tapped the wrong answer is asked again
              void check(text, weekend, month, UNANSWERED);
            }}
          >
            <label htmlFor="list">Stundenliste</label>
            <p id="list-hint">In Excel die Zeilen samt Überschriften markieren, kopieren und hier einfügen. Nötig sind Datum, Beginn und Ende, am besten auch die Pause. Mehrere Personen gehen mit einer Spalte „Name“.</p>
            <textarea id="list" value={text} onChange={(e) => change(e.target.value)} rows={9} spellCheck={false} aria-describedby="list-hint" placeholder={'02.11.2026   07:00   16:00   30\n03.11.2026   07:00   15:30   30'} />
            <p className={styles.files}>
              <label>
                Excel-Dateien auswählen
                <input type="file" multiple accept=".xlsx,.xlsm,.csv" disabled={busy} onChange={(e) => (void take(Array.from(e.target.files ?? [])), (e.target.value = ''))} />
              </label>{' '}
              <span>Auch mehrere auf einmal, mit allen Blättern.</span>
            </p>
            <label className={styles.tick}>
              <input type="checkbox" checked={weekend} onChange={(e) => (setWeekend(e.target.checked), result && void check(text, e.target.checked))} />
              Bei uns wird regelmäßig am Wochenende gearbeitet
            </label>
            <div className={styles.buttons}>
              <button type="submit" className={frame.cta} disabled={busy}>
                {busy ? 'Wird geprüft …' : 'Liste prüfen'}
              </button>
              <button
                type="button"
                className={styles.plain}
                disabled={busy}
                onClick={() => {
                  change(EXAMPLE);
                  void check(EXAMPLE, weekend, '');
                }}
              >
                Beispiel ansehen
              </button>
            </div>
            {error && (
              <p role="alert" className={styles.error}>
                {error}
              </p>
            )}
            <p className={styles.private}>Geprüft wird in deinem Browser. Listen und Dateien werden weder übertragen noch gespeichert.</p>
          </form>
        </div>
      </section>

      {result && (
        <section ref={outcome} data-print className={styles.result} aria-labelledby="result">
          <div className={frame.inner}>
            <p className={styles.paper}>
              Stundenliste, geprüft am {new Date().toLocaleDateString('de-AT')} auf {window.location.host}/stundencheck{weekend && ', regelmäßige Wochenendarbeit angegeben'}
            </p>
            <Outcome result={result} headingRef={heading} />
            {result.read.maybe.length > 0 ? (
              <div className={`${styles.buttons} no-print`}>
                <button type="button" className={frame.cta} onClick={() => answer({ people: true })}>
                  Ja, das sind Personen
                </button>
                <button type="button" className={styles.other} onClick={() => answer({ people: false })}>
                  Nein
                </button>
              </div>
            ) : (
              result.read.mixed &&
              !result.people.length && (
                <button type="button" className={`${frame.cta} ${styles.one}`} onClick={() => answer({ one: true })}>
                  Alles gehört zu einer Person
                </button>
              )
            )}
            {(result.read.needsMonth || month) && (
              <form
                className={`${styles.month} no-print`}
                onSubmit={(e) => {
                  e.preventDefault();
                  if (month) void check(text);
                }}
              >
                <label htmlFor="month">Monat der Liste</label>
                <input id="month" type="month" required value={month} onChange={(e) => setMonth(e.target.value)} placeholder="2026-11" pattern="20\d\d-(0[1-9]|1[0-2])" />
                <button type="submit" className={frame.cta}>
                  Mit diesem Monat prüfen
                </button>
              </form>
            )}
            {result.people.map((p, i) => (
              <Person key={`${p.name} ${i}`} person={p} alone={result.people.length === 1} open={result.people.length === 1 || i === result.people.findIndex((x) => x.days.some((d) => breaches(d.findings)))} />
            ))}
            {result.read.unread.length > 0 && (
              <details className={styles.unread} open={result.read.unread.length <= 5 || !result.people.length}>
                <summary>{result.read.unread.length === 1 ? '1 Zeile wurde' : `${result.read.unread.length} Zeilen wurden`} nicht gelesen</summary>
                <ul>
                  {result.read.unread.slice(0, 50).map((u, i) => (
                    <li key={i}>
                      {u.text} <span>{u.why}</span>
                    </li>
                  ))}
                </ul>
                {result.read.unread.length > 50 && <p>und {result.read.unread.length - 50} weitere</p>}
              </details>
            )}
            {result.people.length > 0 && (
              <button type="button" className={`${styles.plain} ${styles.print} no-print`} onClick={() => window.print()}>
                Ergebnis drucken oder als PDF speichern
              </button>
            )}
          </div>
        </section>
      )}

      <section className={frame.closing}>
        <div className={frame.inner}>
          <h2>Mit Fairhours fällt das am selben Tag auf</h2>
          <p>Dein Team stempelt am Handy. Fehlt eine Pause oder wird die Ruhezeit zu kurz, sieht es die Person gleich und du auch.</p>
          <Link href="/registrieren" className={frame.cta} onClick={() => mine && remember('list', { text, month, answers })}>
            {trialDays} Tage kostenlos testen
          </Link>
          {mine && <p className={styles.taken}>Deine Liste kannst du nach der Registrierung gleich übernehmen. Bis dahin bleibt sie in diesem Tab deines Browsers.</p>}
          <p data-print={result ? '' : undefined} className={styles.small}>Geprüft werden die allgemeinen Grenzen für Erwachsene aus Arbeitszeitgesetz und Arbeitsruhegesetz. Kollektivverträge, Betriebsvereinbarungen und einzelne Branchen haben teils eigene Regeln. Das Ergebnis ersetzt keine Rechtsberatung.</p>
        </div>
      </section>
    </>
  );
}

function Outcome({ result, headingRef }: { result: Result; headingRef: React.RefObject<HTMLHeadingElement> }) {
  const { read, people } = result;
  const all = people.flatMap((p) => p.days);
  const wrong = all.filter((d) => breaches(d.findings)).length;
  const noBreaks = read.shifts.length > 0 && read.shifts.every((s) => s.breakMinutes === null) && all.every((d) => d.shifts.length === 1);
  const noted = all.some((d) => d.findings.length);
  const names = read.maybe.length > 0;
  const unclear = !names && read.mixed && !people.length;
  const title = names
    ? 'Sind das Personen?'
    : unclear
      ? 'Sind das mehrere Personen?'
      : !all.length
      ? read.needsMonth
        ? 'Welcher Monat ist das?'
        : 'Hier steht keine Arbeitszeit, die sich lesen lässt'
      : wrong
        ? `An ${wrong} von ${all.length} ${all.length === 1 ? 'Arbeitstag' : 'Arbeitstagen'} passt etwas nicht`
        : noted
          ? 'Kein Verstoß gefunden, aber etwas zum Nachsehen'
          : 'Kein Verstoß gefunden';
  const dates = read.shifts.map((s) => s.date).sort();
  const lost = read.unread.length;
  return (
    <>
      <h2 id="result" ref={headingRef} tabIndex={-1}>
        {title}
      </h2>
      {names ? (
        <p className={styles.lead}>In der Liste steht {quoted(read.maybe)}. Sind das die Leute, deren Zeiten dort stehen, oder etwas anderes, zum Beispiel Kunden oder Baustellen?</p>
      ) : unclear ? (
        <p className={styles.lead}>Dieselben Tage kommen mehrmals vor, und es steht kein Name dazu. Füge bei mehreren Personen eine Spalte „Name“ ein, oder prüfe jede für sich.</p>
      ) : !all.length ? (
        <p className={styles.lead}>{read.needsMonth ? 'In der Liste steht nur der Tag, aber weder Monat noch Jahr.' : 'Jede Zeile braucht ein Datum, einen Beginn und ein Ende, zum Beispiel „02.11.2026 07:00 16:00 30“.'}</p>
      ) : (
        <>
          <p className={styles.lead} data-testid="read">
            Gelesen: {days(all.length)}, {fmtDate(dates[0])} bis {fmtDate(dates[dates.length - 1])}
            {people.length > 1 && `, ${people.length} Personen`}
            {lost > 0 && <strong>{`, ${lost === 1 ? '1 Zeile' : `${lost} Zeilen`} nicht gelesen`}</strong>}
          </p>
          {!wrong && <p className={styles.lead}>Geprüft sind Pausen, Ruhezeiten, Tage, Wochen und Wochenenden nach den allgemeinen Regeln.</p>}
          {noBreaks && <p className={styles.lead}>In deiner Liste stehen keine Pausen. In der Regel gehören sie in die Aufzeichnung (AZG § 26).</p>}
          <ul className={styles.rules}>
            {RULES.map((r) => {
              const hit = all.filter((d) => d.findings.some((f) => r.codes.includes(f.code)));
              if (!hit.length) return null;
              const breach = hit.some((d) => d.findings.some((f) => r.codes.includes(f.code) && f.breach));
              return (
                <li key={r.title} className={breach ? styles.breach : undefined}>
                  <strong>{days(hit.length)}</strong>
                  <span>{r.title}</span>
                  <small>{r.law}</small>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

function Person({ person, open, alone }: { person: CheckedPerson; open: boolean; alone: boolean }) {
  const shifts = person.days.flatMap((d) => d.shifts);
  const ends = shifts.map((s) => at(s.end) + (at(s.end) <= at(s.start) ? 24 : 0));
  const from = Math.max(0, Math.floor(Math.min(...shifts.map((s) => at(s.start)))) - 1);
  const to = Math.max(from + 10, Math.ceil(Math.max(...ends)) + 1);
  const step = to - from > 14 ? 4 : 2;
  const hours = Array.from({ length: to - from + 1 }, (_, i) => from + i).filter((h) => h % step === 0);
  const place = (h: number) => `${((h - from) / (to - from)) * 100}%`;
  const wrong = person.days.filter((d) => breaches(d.findings)).length;
  return (
    <details className={styles.person} open={open}>
      <summary>
        <strong>{person.name || (alone ? 'Tag für Tag' : 'Ohne Namen')}</strong> <span>{`${days(person.days.length)}, ${fmtH(person.workedMinutes)}${wrong ? `, an ${wrong} passt etwas nicht` : ''}`}</span>
      </summary>
      <table>
        <thead>
          <tr className={styles.whose} aria-hidden>
            <th>
              {[person.name, `${fmtDate(person.days[0].date)} bis ${fmtDate(person.days[person.days.length - 1].date)}`, `geprüft am ${new Date().toLocaleDateString('de-AT')}`].filter(Boolean).join(', ')}
            </th>
          </tr>
          <tr>
            <th scope="col">Tag</th>
            <th scope="col">
              <span className="sr-only">Beginn, Ende und Pause</span>
              <span className={styles.axis} aria-hidden>
                {hours.map((h) => (
                  <i key={h} style={{ left: place(h) }}>
                    {h % 24}
                  </i>
                ))}
              </span>
            </th>
            <th scope="col">Stunden</th>
            <th scope="col">Hinweis</th>
          </tr>
        </thead>
        <tbody>
          {person.days.map((d) => (
            <Row key={d.date} day={d} place={place} />
          ))}
        </tbody>
      </table>
    </details>
  );
}

function Row({ day, place }: { day: CheckedDay; place: (h: number) => string }) {
  const pause = day.shifts.some((s) => s.breakMinutes) ? `, Pause ${day.pauseMinutes} min` : '';
  return (
    <tr className={breaches(day.findings) ? styles.breach : undefined}>
      <th scope="row">{fmtDate(day.date, { weekday: true, year: false })}</th>
      <td className={styles.times}>
        <span className={styles.bar} aria-hidden>
          {day.shifts.map((s, i) => {
            const end = at(s.end) + (at(s.end) <= at(s.start) ? 24 : 0);
            return <i key={i} style={{ left: place(at(s.start)), right: `calc(100% - ${place(end)})` }} />;
          })}
        </span>
        <span>
          {day.shifts.map((s) => `${s.start}–${s.end}`).join(' und ')}
          {pause}
        </span>
      </td>
      <td className={styles.sum}>{fmtH(day.workedMinutes)}</td>
      <td className={styles.notes}>
        {day.findings.map((f) => (
          <span key={f.code} className={f.breach ? styles.red : undefined}>
            {f.text}
          </span>
        ))}
      </td>
    </tr>
  );
}
