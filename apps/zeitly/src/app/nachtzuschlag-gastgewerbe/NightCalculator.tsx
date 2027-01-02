'use client';
import { useState } from 'react';
import { nightShare, shareOf, type NightShare } from '@/domain/night-supplement';
import { fmtAmount, parseAmount } from '@/domain/pay-items';
import styles from './night.module.css';

const DAYS = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'];
/** Two evenings to begin with, so that there is something to see. */
const EXAMPLE: Record<number, Shift> = { 4: { start: '17:00', end: '01:30' }, 5: { start: '17:00', end: '03:15' } };
interface Shift {
  start: string;
  end: string;
}

/** The part of the day around the night, from 16 to 8 o'clock. */
const FROM = 16;
const HOURS = 16;
const at = (hour: number) => `${(Math.min(Math.max(hour - FROM, 0), HOURS) / HOURS) * 100}%`;
const hourOf = (time: string) => Number(time.slice(0, 2)) + Number(time.slice(3)) / 60;
const PARTS = ['', 'ein Sechstel', 'ein Drittel', '', 'zwei Drittel', '', 'der volle Zuschlag'];

function Night({ shift, share, whole }: { shift: Shift; share: NightShare | null; whole: number }) {
  const night = hourOf(shift.start) < 6;
  const from = hourOf(shift.start) + (night ? 24 : 0);
  const to = hourOf(shift.end) + (night || hourOf(shift.end) <= hourOf(shift.start) ? 24 : 0);
  return (
    <div className={styles.night} aria-hidden>
      {share && <span className={styles.work} style={{ left: at(from), right: `calc(100% - ${at(to)})` }} />}
      {[0, 1, 2].map((i) => {
        const counts = !!share?.sixths && share.spans[i];
        return (
          <span key={i} className={counts ? `${styles.span} ${styles.counts}` : styles.span} style={{ left: at(24 + i * 2), width: `${200 / HOURS}%` }}>
            {counts && shareOf(share.late ? 1 : 2, whole).toFixed(2).replace('.', ',')}
          </span>
        );
      })}
      {[18, 20, 22, 24, 26, 28, 30].map((h) => (
        <span key={h} className={styles.hour} style={{ left: at(h) }}>
          {h % 24}
        </span>
      ))}
    </div>
  );
}

export function NightCalculator({ amount }: { amount: string }) {
  const [whole, setWhole] = useState(amount);
  const [week, setWeek] = useState<Shift[]>(() => DAYS.map((_, i) => EXAMPLE[i] ?? { start: '', end: '' }));
  const value = parseAmount(whole);
  const euro = value && value > 0 && value <= 1000 ? value : null;
  const set = (i: number, change: Partial<Shift>) => setWeek(week.map((s, n) => (n === i ? { ...s, ...change } : s)));
  const shares = week.map((s) => (s.start && s.end && s.start !== s.end ? nightShare(s.start, s.end) : undefined));
  const sum = euro === null ? null : shares.reduce((n, s) => n + Math.round(shareOf(s?.sixths ?? 0, euro) * 100), 0) / 100;
  const nights = shares.filter((s) => s?.sixths).length;

  const result = (s: NightShare | null | undefined, shift: Shift) =>
    s === undefined ? (shift.start && shift.end ? 'Beginn und Ende sind gleich.' : '')
    : s === null ? 'Mehr als 16 Stunden. Stimmen die Zeiten?'
    : s.sixths ? <><strong>{euro === null ? '' : `${fmtAmount(shareOf(s.sixths, euro), 'eur')} `}</strong>{PARTS[s.sixths]}</>
    : s.late ? 'Kein Zuschlag, Beginn ab 5:30 Uhr'
    : 'Kein Zuschlag';
  return (
    <div className={styles.tool}>
      <div className={styles.amount}>
        <label htmlFor="whole">Zuschlag für die ganze Nacht (€)</label>
        <input id="whole" inputMode="decimal" autoComplete="off" value={whole} onChange={(e) => setWhole(e.target.value)} aria-describedby="whole-hint" aria-invalid={euro === null} />
        <p id="whole-hint" className={euro === null ? styles.wrong : undefined}>{euro === null ? 'Bitte den Betrag in Euro angeben, z. B. 28,50.' : 'Steht in eurer Lohnordnung. Er ändert sich, vergleiche ihn bitte.'}</p>
      </div>
      <ul className={styles.week}>
        {DAYS.map((day, i) => (
          <li key={day} data-day={day} className={shares[i] === undefined ? styles.empty : undefined}>
            <h3>{day}</h3>
            <div className={styles.times}>
              <label>
                Beginn
                <input type="time" aria-label={`${day}, Beginn`} value={week[i].start} onChange={(e) => set(i, { start: e.target.value })} />
              </label>
              <label>
                Ende
                <input type="time" aria-label={`${day}, Ende`} value={week[i].end} onChange={(e) => set(i, { end: e.target.value })} />
              </label>
            </div>
            <Night shift={week[i]} share={shares[i] ?? null} whole={euro ?? 0} />
            <p className={styles.result}>{result(shares[i], week[i])}</p>
          </li>
        ))}
      </ul>
      <p className={styles.sum} role="status">
        {sum === null ? 'Ohne Betrag gibt es keine Summe.' : <><strong>{fmtAmount(sum, 'eur')}</strong> für {nights === 1 ? 'eine Nacht' : `${nights} Nächte`} in dieser Woche</>}
      </p>
      <button type="button" className={styles.clear} onClick={() => setWeek(DAYS.map(() => ({ start: '', end: '' })))}>
        Alle Zeiten leeren
      </button>
    </div>
  );
}
