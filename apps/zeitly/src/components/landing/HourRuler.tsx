import styles from './landing.module.css';

const FROM = 5.5;
const TO = 18.5;
const at = (hour: number) => `${((hour - FROM) / (TO - FROM)) * 100}%`;
const clock = (h: number, m: number) => h + m / 60;

/** Lena's day as on the phone beside it: 07:02 to 14:10 with a break from 12:00 to 12:30. */
const START = clock(7, 2);
const BREAK = clock(12, 0);
const RESUME = clock(12, 30);
const NOW = clock(14, 10);

const QUARTERS = Array.from({ length: (TO - FROM) * 4 + 1 }, (_, i) => FROM + i / 4);
const HOURS = Array.from({ length: 13 }, (_, i) => 6 + i);

/** A folding rule marked in hours, with one working day laid along it. Decoration for the figures on the phone. */
export function HourRuler() {
  return (
    <div className={styles.ruler} aria-hidden>
      <div className={styles.day}>
        <span className={styles.dayLabel} style={{ left: at(START) }}>07:02</span>
        <span className={styles.dayLabel} style={{ left: at(BREAK) }}>Pause</span>
        <span className={styles.dayLabel} style={{ left: at(NOW) }}>14:10</span>
        <span className={styles.work} style={{ left: at(START), right: `calc(100% - ${at(BREAK)})` }} />
        <span className={styles.pause} style={{ left: at(BREAK), right: `calc(100% - ${at(RESUME)})` }} />
        <span className={styles.work} style={{ left: at(RESUME), right: `calc(100% - ${at(NOW)})` }} />
      </div>
      <div className={styles.hours}>
        {HOURS.map((h) => (
          <span key={h} style={{ left: at(h) }}>{h}</span>
        ))}
      </div>
      <svg className={styles.ticks} width="100%" height="30">
        {QUARTERS.map((q) => (
          <line key={q} x1={at(q)} x2={at(q)} y1={Number.isInteger(q) ? 0 : Number.isInteger(q * 2) ? 11 : 19} y2="30" />
        ))}
      </svg>
    </div>
  );
}
