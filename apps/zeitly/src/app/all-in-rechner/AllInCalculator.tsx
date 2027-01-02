'use client';
import { useState } from 'react';
import { coverYear, hourOf } from '@/domain/all-in';
import { parseEuro } from '@/domain/costs';
import { fmtAmount, parseAmount } from '@/domain/pay-items';
import styles from './all-in.module.css';

const MONTHS = ['Jänner', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
/** Something to see before anything is entered. */
const EXAMPLE = [12, 14, 22, 18, 10, 16, 8, 6, 20, 24, 28, 12];
const euro = (n: number) => fmtAmount(n, 'eur');
const hoursOf = (text: string) => (text.trim() ? parseEuro(text.trim()) : 0);

export function AllInCalculator() {
  const [v, setV] = useState({ pay: '3.650', base: '3.200', divider: '150', double: '' });
  const [months, setMonths] = useState(() => EXAMPLE.map(String));
  const [pay, base, divider, double] = [parseAmount(v.pay), parseAmount(v.base), parseAmount(v.divider), hoursOf(v.double)];
  const hours = months.map(hoursOf);
  const wrong = {
    pay: !pay || pay > 100_000 ? 'Bitte das Gehalt im Monat angeben, z. B. 3.800.' : null,
    base: !base ? 'Bitte das Grundgehalt im Monat angeben, z. B. 3.200.' : pay && base > pay ? 'Höher als das ganze Gehalt?' : null,
    divider: !divider || divider < 50 || divider > 250 ? 'Bitte eine Zahl zwischen 50 und 250 angeben, z. B. 150.' : null,
    double: double === null || double < 0 || double > 1000 ? 'Bitte die Stunden angeben, z. B. 10.' : null,
  };
  const badMonth = hours.findIndex((h) => h === null || h < 0 || h > 200);
  const ready = !Object.values(wrong).some(Boolean) && badMonth < 0;
  const terms = ready ? { from: '', pay: pay!, base: base!, divider: divider! } : null;
  const year = terms ? coverYear(terms, hours as number[], double!) : null;
  const most = Math.max(1, ...hours.map((h) => h ?? 0));
  const left = year ? Math.round((year.room - year.worth) * 100) / 100 : 0;
  const ends = year ? year.held.findIndex((h) => h !== null && h < 0.9999) : -1;
  // used up exactly at the end of a month
  const full = year && ends >= 0 && year.held[ends]! < 0.0001 ? year.held.findLastIndex((h, i) => i < ends && h !== null) : -1;

  const field = (key: keyof typeof v, label: string, hint: string) => (
    <div className={styles.field}>
      <label htmlFor={`ai-${key}`}>{label}</label>
      <input id={`ai-${key}`} inputMode="decimal" autoComplete="off" value={v[key]} onChange={(e) => setV({ ...v, [key]: e.target.value })} aria-invalid={!!wrong[key]} aria-describedby={`ai-${key}-hint`} />
      <p id={`ai-${key}-hint`} className={wrong[key] ? styles.wrong : undefined}>
        {wrong[key] ?? hint}
      </p>
    </div>
  );
  return (
    <div className={styles.tool}>
      <div className={styles.fields}>
        {field('pay', 'Gehalt mit All-in, brutto im Monat (€)', 'Bei einer Überstundenpauschale: Grundgehalt und Pauschale zusammen.')}
        {field('base', 'Davon Grundgehalt (€)', 'Steht im Dienstvertrag, sonst das Mindestgehalt laut Kollektivvertrag.')}
        {field('divider', 'Überstundenteiler', terms ? `Aus dem Kollektivvertrag. Eine Überstunde kostet hier ${euro(hourOf(terms) * 1.5)}.` : 'Steht im Kollektivvertrag.')}
        {field('double', 'Stunden mit 100 % Zuschlag im ganzen Jahr', 'Zum Beispiel nachts oder am Sonntag, je nach Kollektivvertrag.')}
      </div>

      <h3 className={styles.title}>Überstunden mit 50 % Zuschlag je Monat</h3>
      <ul className={styles.year}>
        {MONTHS.map((name, i) => {
          const h = hours[i] ?? 0;
          const held = year?.held[i];
          return (
            <li key={name} data-month={name}>
              <div className={styles.bar} aria-hidden>
                <span className={styles.held} style={{ flexGrow: h * (held ?? 1) }} />
                <span className={styles.owed} style={{ flexGrow: h * (1 - (held ?? 1)) }} />
                <span style={{ flexGrow: Math.max(0, most - h) }} />
              </div>
              <label htmlFor={`ai-m${i}`}>{name}</label>
              <input id={`ai-m${i}`} inputMode="decimal" autoComplete="off" value={months[i]} onChange={(e) => setMonths(months.map((m, n) => (n === i ? e.target.value : m)))} aria-invalid={hours[i] === null || h < 0 || h > 200} />
            </li>
          );
        })}
      </ul>
      <p className={styles.legend} aria-hidden>
        <span className={styles.held} /> im Gehalt enthalten <span className={styles.owed} /> nachzuzahlen
      </p>

      <div className={styles.result} role="status">
        {!year ? (
          <p>{badMonth >= 0 ? `Bitte bei ${MONTHS[badMonth]} die Stunden angeben, z. B. 12.` : 'Mit Gehalt, Grundgehalt und Teiler siehst du hier das Ergebnis.'}</p>
        ) : left < 0 ? (
          <>
            <p className={styles.main}>
              Am Jahresende fehlen <strong>{euro(-left)}</strong> brutto.
            </p>
            <p>
              {year.room <= 0 ? 'Über dem Grundgehalt ist nichts für Überstunden da.' : ends >= 0 ? `Das Gehalt reicht bis ${full >= 0 ? `Ende ${MONTHS[full]}` : `in den ${MONTHS[ends]}`}. ` : ''}
              {year.room > 0 && `Überstunden im Wert von ${euro(year.worth)}, dafür sind im Jahr ${euro(year.room)} im Gehalt.`}
            </p>
          </>
        ) : (
          <>
            <p className={styles.main}>
              Das Gehalt reicht. Es bleiben <strong>{euro(left)}</strong>.
            </p>
            <p>
              {terms && left > 0 ? `Dafür haben im Jahr noch ${Math.floor(left / (hourOf(terms) * 1.5) + 1e-6)} Überstunden mit 50 % Zuschlag Platz. ` : ''}Überstunden im Wert von {euro(year.worth)}, dafür sind {euro(year.room)} im Gehalt.
            </p>
          </>
        )}
      </div>
      <button type="button" className={styles.clear} onClick={() => setMonths(MONTHS.map(() => ''))}>
        Alle Monate leeren
      </button>
    </div>
  );
}
