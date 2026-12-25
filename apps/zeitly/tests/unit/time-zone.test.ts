import { expect, it } from 'vitest';
import { zonedParts } from '@/domain/time';
import { fmtDateTime, fmtTime } from '@/lib/format';

/** The remembered offsets give what Intl says, also around the changes of the clock. */
it.each(['Europe/Vienna', 'Europe/London', 'America/New_York', 'Asia/Kolkata', 'Australia/Lord_Howe', 'UTC'])('local time in %s', (timeZone) => {
  const intl = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const check = (ms: number) => {
    const p = Object.fromEntries(intl.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
    expect(zonedParts(new Date(ms), timeZone), new Date(ms).toISOString()).toEqual({ year: p.year, month: p.month, day: p.day, hour: p.hour, minute: p.minute, second: p.second });
  };
  for (let ms = Date.UTC(1998, 0, 1); ms < Date.UTC(2031, 0, 1); ms += 37 * 3_600_000 + 61_234) check(ms);
  // every minute of the days on which clocks change here
  for (const day of [Date.UTC(2027, 2, 28), Date.UTC(2026, 9, 25)]) for (let m = -5; m < 180; m++) check(day + m * 60_000 + 59_999);
});
it('a date that is none is refused as before', () => {
  expect(() => zonedParts('kein Datum', 'Europe/Vienna')).toThrow(RangeError);
});

it.each(['Europe/Vienna', 'America/New_York', 'Asia/Kathmandu', 'UTC'])('times are written as Intl writes them: %s', (timeZone) => {
  const time = new Intl.DateTimeFormat('de-AT', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  const both = new Intl.DateTimeFormat('de-AT', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone });
  for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2027, 0, 2); at += 41 * 60_000 + 7_000) {
    const iso = new Date(at).toISOString();
    expect([fmtTime(iso, timeZone), fmtDateTime(iso, timeZone)], iso).toEqual([time.format(at), both.format(at)]);
  }
});
