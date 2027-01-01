import { nightShare, shareOf } from '@/domain/night-supplement';
import { describe, expect, it } from 'vitest';
import { TRADES, allowanceSchema, allowancesIn, allowancesOf, countAllowance, describeAllowance, extraMinutes, withAllowance, type Allowance } from '@/domain/allowances';
import { DEFAULT_PLACES, type Places } from '@/domain/places';

const rule = (more: Partial<Allowance> = {}): Allowance => ({ id: '11111111-1111-4111-8111-111111111111', from: '2026-01', label: 'Außendienst', code: '', kind: 'place', place: 'field', minMinutes: 0, days: 'all', unit: 'st', amount: null, departmentId: null, ...more });
type Day = Parameters<typeof countAllowance>[1][number];
const day = (weekday: number, more: Partial<Day> = {}): Day => ({ date: `2026-03-0${weekday + 1}`, weekday, holidayFactor: 0, workedMinutes: 0, oncallMinutes: 0, nightMinutes: 0, locations: {}, entries: [], ...more });
const at = (place: Day['locations'], workedMinutes = Object.values(place).reduce<number>((a, b) => a + (b ?? 0), 0)) => ({ locations: place, workedMinutes });
const count = (r: Partial<Allowance>, days: Day[], places: Places = DEFAULT_PLACES) => countAllowance(rule(r), days, places);

describe('allowances that follow from the records', () => {
  it('days at a place, also under its earlier name, from so many hours on', () => {
    const days = [day(1, at({ field: 120, office: 360 })), day(2, at({ field: 480 })), day(3, at({ office: 480 }))];
    expect(count({}, days)).toEqual({ days: 2, qty: 2 });
    expect(count({ minMinutes: 180 }, days)).toEqual({ days: 1, qty: 1 });
    const places: Places = { list: ['site:Filiale Graz', 'office'], standard: 'office', former: [['site:Graz', 'site:Filiale Graz']] };
    const moved = [day(1, at({ 'site:Graz': 60 })), day(2, at({ 'site:Filiale Graz': 60 })), day(3, at({ 'site:Linz': 60 }))];
    expect(count({ place: 'site:Filiale Graz' }, moved, places).days).toBe(2);
    // chosen before the place was renamed
    expect(count({ place: 'site:Graz' }, moved, places).days).toBe(2);
    expect(count({ place: 'site:Linz' }, moved, places).days).toBe(1);
    // the break that is taken off by itself
    expect(count({ unit: 'h' }, [day(1, at({ field: 510 }, 480))])).toEqual({ days: 1, qty: 8 });
  });
  it('days, hours or an amount for each day', () => {
    const days = [day(1, { nightMinutes: 100 }), day(2, { nightMinutes: 150 }), day(3)];
    const night = { kind: 'night', place: null } as const;
    expect(count({ ...night, unit: 'h' }, days)).toEqual({ days: 2, qty: 4.17 });
    expect(count({ ...night, unit: 'eur', amount: 12.35 }, days)).toEqual({ days: 2, qty: 24.7 });
    expect(count({ ...night, unit: 'd' }, [])).toEqual({ days: 0, qty: 0 });
  });
  it('a holiday counts with the weekend', () => {
    const days = [1, 2, 6, 7].map((w) => day(w, { oncallMinutes: 900, holidayFactor: w === 2 ? 1 : w === 1 ? 0.5 : 0 }));
    expect((['all', 'workdays', 'off'] as const).map((d) => count({ kind: 'oncall', place: null, days: d }, days).days)).toEqual([4, 1, 3]);
    expect(count({ kind: 'work', place: null }, days).days).toBe(0);
  });
  it('a place, an amount: only where they belong, and broken settings are none', () => {
    const ok = (r: Partial<Allowance>) => allowanceSchema.safeParse(rule(r)).success;
    expect([ok({}), ok({ place: null }), ok({ kind: 'work' }), ok({ unit: 'eur' }), ok({ amount: 5 }), ok({ unit: 'eur', amount: 5 })]).toEqual([true, false, false, false, false, true]);
    expect(allowancesOf({ allowances: [{ label: 'x' }] })).toEqual([]);
    expect(allowancesOf({ allowances: [rule()] })).toEqual([rule()]);
  });
  it('a night in two parts counts for the day it began', () => {
    // Monday 2 to Wednesday 4 March 2026, times in UTC, one hour behind
    const part = (type: string, from: string, to: string) => ({ type, startAt: `2026-03-${from}:00.000Z`, endAt: `2026-03-${to}:00.000Z` }) as never;
    const duty = (...days: Array<[number, unknown[]]>) => count({ kind: 'oncall', place: null }, days.map(([w, entries]) => day(w, { oncallMinutes: 400, entries: entries as never }))).days;
    const evening = part('oncall', '02T16:00', '02T22:59');
    expect(duty([1, [evening]], [2, [part('oncall', '02T23:00', '03T07:00')]])).toBe(1);
    // the same evening again, and a duty that begins when a whole night ends
    expect(duty([1, [evening]], [2, [part('oncall', '02T23:00', '03T07:00'), part('oncall', '03T16:00', '03T22:59')]])).toBe(2);
    expect(duty([1, [part('oncall', '02T16:00', '03T07:00')]], [2, [part('oncall', '03T07:00', '03T15:00')]])).toBe(2);
    // called out at one, on call again from two
    expect(duty([1, [part('oncall', '02T16:00', '03T00:00')]], [2, [part('work', '03T00:00', '03T01:00'), part('oncall', '03T01:00', '03T07:00')]])).toBe(1);
    expect(duty([1, [part('oncall', '02T16:00', '03T00:00')]], [2, [part('oncall', '03T01:00', '03T07:00')]])).toBe(2);
    const night = [day(1, { nightMinutes: 120, entries: [part('work', '02T21:00', '02T23:00')] }), day(2, { nightMinutes: 300, entries: [part('work', '02T23:00', '03T04:00')] })];
    expect(count({ kind: 'night', place: null, unit: 'h' }, night)).toEqual({ days: 1, qty: 7 });
  });
  it('the night supplement of hotels and restaurants: a third for each span of two hours after midnight with work in it', () => {
    const bar = { kind: 'hospitality', place: null, unit: 'eur', amount: 28.5 } as const;
    // Monday 2 March 2026 on; times in UTC, one hour behind
    const work = (from: string, to: string, more: object = {}) => ({ type: 'work', startAt: `2026-03-${from}:00.000Z`, endAt: `2026-03-${to}:00.000Z`, breaks: null, ...more }) as never;
    const nights = (...days: Array<[number, unknown[]]>) => count(bar, days.map(([w, entries]) => day(w, { entries: entries as never })));
    const one = (from: string, to: string, more?: object) => nights([1, [work(from, to, more)]]).qty;
    expect(one('02T16:00', '02T23:00')).toBe(0); // until midnight
    expect(one('02T16:00', '02T23:01')).toBe(9.5);
    expect(one('02T16:00', '03T01:00')).toBe(9.5); // two hours
    expect(one('02T16:00', '03T01:01')).toBe(19);
    expect(one('02T21:00', '03T05:00')).toBe(28.5);
    expect(one('02T21:00', '03T07:00')).toBe(28.5);
    // beginning just before four, just before five, from five on, from half past five on
    expect([one('03T02:59', '03T10:00'), one('03T03:59', '03T10:00'), one('03T04:00', '03T10:00'), one('03T04:29', '03T10:00'), one('03T04:30', '03T10:00')]).toEqual([19, 9.5, 4.75, 4.75, 0]);
    // the clock counts and not the length: from one to three are two spans, from two to four is one, from three on two
    expect([one('03T00:00', '03T02:00'), one('03T01:00', '03T03:00'), one('03T02:00', '03T10:00')]).toEqual([19, 9.5, 19]);
    // the examples of the chamber of commerce: until 03:15, from 05:15 on
    expect([one('02T16:00', '03T02:15'), one('03T04:15', '03T10:00')]).toEqual([19, 4.75]);
    // a break from two to four, when it is known
    expect(one('02T16:00', '03T03:30', { breaks: [{ start: '2026-03-03T01:00:00.000Z', end: '2026-03-03T03:00:00.000Z' }] })).toBe(19);
    expect(one('02T16:00', '03T03:30', { breakMinutes: 120 })).toBe(28.5);
    // two parts of one night are one night, two nights are two
    expect(nights([1, [work('02T16:00', '02T23:30')]], [2, [work('02T23:45', '03T00:50'), work('03T16:00', '04T00:30')]])).toEqual({ days: 2, qty: 19 });
    // the night on which two o'clock comes twice: the first time counts, for one that was clocked
    const autumn = (endAt: string) => count(bar, [day(6, { date: '2026-10-24', entries: [work('02T16:00', '02T17:00', { startAt: '2026-10-24T15:00:00.000Z', endAt })] as never })]).qty;
    expect([autumn('2026-10-25T00:00:00.000Z'), autumn('2026-10-25T00:30:00.000Z'), autumn('2026-10-25T03:30:00.000Z')]).toEqual([9.5, 19, 28.5]);
    // seconds of the clock begin no further third: 00:00:40 is shown as 00:00
    const clocked = (endAt: string) => one('02T16:00', '02T23:00', { startAt: '2026-03-02T16:00:05.000Z', endAt }).valueOf();
    expect([clocked('2026-03-02T23:00:40.000Z'), clocked('2026-03-03T01:00:59.000Z'), clocked('2026-03-03T01:01:00.000Z')]).toEqual([0, 9.5, 19]);
    // a night across the edge of the month belongs to the one in which it began
    const evening = day(1, { entries: [work('02T16:00', '02T23:30')] });
    const morning = day(2, { entries: [work('02T23:45', '03T05:00')] });
    expect(countAllowance(rule(bar), [evening], DEFAULT_PLACES, { after: morning })).toEqual({ days: 1, qty: 28.5 });
    expect(countAllowance(rule(bar), [morning], DEFAULT_PLACES, { before: evening })).toEqual({ days: 0, qty: 0 });
    expect(one('02T16:00', '03T02:00', { type: 'oncall' })).toBe(0);
    expect(describeAllowance(rule(bar))).toBe('je Nacht im Gastgewerbe: ein Drittel je begonnenem Zeitfenster (0–2, 2–4, 4–6 Uhr), 28,50 € für die ganze Nacht');
    expect(allowanceSchema.safeParse(rule({ ...bar, unit: 'h', amount: null })).success).toBe(false);
  });
  it('the calculator for visitors says the same as the bookings', () => {
    const clock = (q: number) => `${String(Math.floor(q / 12) % 24).padStart(2, '0')}:${String((q % 12) * 5).padStart(2, '0')}`;
    const bar = { kind: 'hospitality', place: null, unit: 'eur', amount: 28.5 } as const;
    const odd = { ...bar, amount: 28.41 };
    const base = Date.UTC(2026, 2, 1, 23); // Monday 2 March, midnight in Vienna
    for (let from = 0; from < 288; from += 5) for (let length = 1; length <= 192; length += 7) {
      const [startAt, endAt] = [from, from + length].map((q) => new Date(base + q * 300_000).toISOString());
      const share = nightShare(clock(from), clock(from + length))!;
      expect(shareOf(share.sixths, 28.41), `${clock(from)} to ${clock(from + length)}`).toBe(count(odd, [day(1, { entries: [{ type: 'work', startAt, endAt, breaks: null } as never] })]).qty);
    }
    expect(nightShare('08:00', '07:00')).toBeNull();
    expect(nightShare('04:59', '10:00')!.sixths).toBe(2);
  });
  it('work between two times: evenings and Saturdays in shops, nights in a bakery', () => {
    // 2 March 2026 is a Monday; times in UTC, one hour behind
    const work = (from: string, to: string, more: object = {}) => ({ type: 'work', startAt: `2026-03-${from}:00.000Z`, endAt: `2026-03-${to}:00.000Z`, breakMinutes: 0, breaks: null, ...more }) as never;
    const hours = (w: [string, string], more: Partial<Allowance>, ...days: Array<[number, number, unknown[]]>) =>
      count({ kind: 'hours', place: null, unit: 'h', window: { start: w[0], end: w[1] }, ...more }, days.map(([wd, workedMinutes, entries]) => day(wd, { workedMinutes, entries: entries as never })));
    const evening: [number, number, unknown[]] = [1, 540, [work('02T11:00', '02T20:00')]]; // 12:00 to 21:00
    expect(hours(['18:30', '20:00'], {}, evening)).toEqual({ days: 1, qty: 1.5 });
    expect(hours(['20:00', '00:00'], {}, evening)).toEqual({ days: 1, qty: 1 });
    const saturday: [number, number, unknown[]] = [6, 480, [work('07T09:00', '07T17:30', { breakMinutes: 30, breaks: [{ start: '2026-03-07T12:30:00.000Z', end: '2026-03-07T13:00:00.000Z' }] })]]; // 10:00 to 18:30, lunch at 13:30
    expect(hours(['13:00', '18:00'], { days: 'saturday' }, evening, saturday)).toEqual({ days: 1, qty: 4.5 });
    expect(hours(['18:00', '20:00'], { days: 'workdays' }, evening, saturday)).toEqual({ days: 1, qty: 2 });
    // from Friday 22:00 to Saturday 05:00, booked on Friday: the calendar says which day of the week an hour belongs to
    const night: [number, number, unknown[]] = [5, 420, [work('06T21:00', '07T04:00')]];
    expect(hours(['20:00', '04:00'], {}, night)).toEqual({ days: 1, qty: 6 });
    // paid by the shift, not by the calendar
    expect(hours(['22:00', '06:00'], { unit: 'eur', amount: 10 }, night)).toEqual({ days: 1, qty: 10 });
    expect(hours(['22:00', '06:00'], { unit: 'st' }, [5, 119, [work('06T21:00', '06T22:59')]], [6, 301, [work('06T22:59', '07T04:00')]])).toEqual({ days: 1, qty: 1 });
    expect([hours(['18:30', '20:00'], { minMinutes: 90 }, evening).days, hours(['18:30', '20:00'], { minMinutes: 91 }, evening).days]).toEqual([1, 0]);
    expect(hours(['20:00', '04:00'], { days: 'workdays' }, night)).toEqual({ days: 1, qty: 2 });
    expect(hours(['04:00', '06:00'], {}, night)).toEqual({ days: 1, qty: 1 });
    // a break of which only the length is known cannot be placed; never more than was worked
    expect(hours(['20:00', '05:00'], {}, [5, 390, [work('06T21:00', '07T04:00', { breakMinutes: 30 })]]).qty).toBe(6.5);
    expect(hours(['18:30', '20:00'], {}, [1, 120, [work('02T11:00', '02T20:00', { type: 'travel' })]]).qty).toBe(1.5);
    expect(countAllowance(rule({ kind: 'hours', place: null, unit: 'h', window: { start: '18:30', end: '20:00' } }), [day(1, { workedMinutes: 120, entries: [work('02T11:00', '02T20:00', { type: 'travel' })] })], DEFAULT_PLACES, { travelIsWork: false }).qty).toBe(0);
    // a holiday that is not among the days of the month
    expect(countAllowance(rule({ kind: 'hours', place: null, unit: 'h', window: { start: '00:00', end: '06:00' }, days: 'off' }), [day(2, { workedMinutes: 420, entries: [work('03T21:00', '04T04:00')] })], DEFAULT_PLACES, { holidayFactor: (d) => (d === '2026-03-04' ? 1 : 0) })).toEqual({ days: 1, qty: 5 });
    const ok = (r: Partial<Allowance>) => allowanceSchema.safeParse(rule({ kind: 'hours', place: null, ...r })).success;
    expect([ok({}), ok({ window: { start: '18:30', end: '20:00' } }), ok({ window: { start: '18:30', end: '18:30' } }), ok({ kind: 'work', window: { start: '18:30', end: '20:00' } })]).toEqual([false, true, false, false]);
    expect(describeAllowance(rule({ kind: 'hours', place: null, unit: 'h', days: 'saturday', window: { start: '13:00', end: '18:00' } }))).toBe('je Tag mit Arbeit zwischen 13:00 und 18:00 Uhr, nur Samstag ohne Feiertage, gemeldet werden die Stunden');
  });
  it('the lists for some trades are valid and have names of their own', () => {
    const all = Object.values(TRADES).flat();
    for (const r of all) expect(allowanceSchema.safeParse({ ...r, id: rule().id, from: '2026-01' }).success, r.label).toBe(true);
    expect(new Set(all.map((r) => r.label)).size).toBe(all.length);
  });
  it('up to so many hours: a day counts for one of two steps, never for both', () => {
    const days = [180, 210, 540, 541].map((m, i) => day(i + 1, { workedMinutes: m, locations: { field: m } }));
    const [small, large] = TRADES.Bau.map((r) => ({ ...r, id: rule().id, from: '2026-01' }));
    expect([countAllowance(small, days, DEFAULT_PLACES).days, countAllowance(large, days, DEFAULT_PLACES).days]).toEqual([2, 1]);
    expect([describeAllowance(small), describeAllowance(large)]).toEqual(['je Tag am Ort „Außendienst“ mit mehr als 3 h bis 9 h, gemeldet wird die Zahl der Tage', 'je Tag am Ort „Außendienst“ mit mehr als 9 h, gemeldet wird die Zahl der Tage']);
    expect(describeAllowance(rule({ maxMinutes: 300 }))).toContain('„Außendienst“ bis 5 h');
    expect([{ minMinutes: 300, maxMinutes: 299 }, { kind: 'hospitality', place: null, unit: 'eur', amount: 20, maxMinutes: 300 }].map((r) => allowanceSchema.safeParse(rule(r as Partial<Allowance>)).success)).toEqual([false, false]);
  });
  it('the day allowance of drivers: a twelfth for every hour begun, by calendar day, once they are away for more than three hours', () => {
    // Monday 2 March 2026 on; times in UTC, one hour behind
    const e = (from: string, to: string, more: object = {}) => ({ type: 'work', location: 'field', startAt: `2026-03-${from}:00.000Z`, endAt: `2026-03-${to}:00.000Z`, breakMinutes: 0, breaks: null, ...more }) as unknown as Day['entries'][number];
    const daily = { unit: 'eur', amount: 27.6, minMinutes: 181, twelfths: true } as const;
    const worth = (...days: Array<[number, Day['entries']]>) => count(daily, days.map(([w, entries]) => day(w, { entries })));
    const one = (...entries: Day['entries']) => worth([1, entries]).qty;
    expect([one(e('02T05:00', '02T08:00')), one(e('02T05:00', '02T08:01')), one(e('02T05:00', '02T13:30')), one(e('02T05:00', '02T19:00'))]).toEqual([0, 9.2, 20.7, 27.6]);
    // away is away: the break and the way count
    expect(one(e('02T05:00', '02T13:30', { breakMinutes: 45 }))).toBe(20.7);
    expect(one(e('02T05:00', '02T07:00'), e('02T07:30', '02T09:00', { type: 'travel' }))).toBe(9.2);
    // back at the depot in between, or for a long time at home: two tours, neither is long enough
    expect(one(e('02T05:00', '02T07:30'), e('02T07:30', '02T08:30', { location: 'office' }), e('02T08:30', '02T11:00'))).toBe(0);
    expect(one(e('02T05:00', '02T07:30'), e('02T12:00', '02T14:30'))).toBe(0);
    // two long ones never bring more than a full day
    expect(one(e('02T03:00', '02T10:00'), e('02T14:00', '02T21:00'))).toBe(27.6);
    // a tour over midnight brings two hours on Monday and three on Tuesday, in one booking or two
    expect(worth([1, [e('02T21:00', '03T02:00')]], [2, []])).toEqual({ days: 2, qty: 11.5 });
    expect(worth([1, [e('02T21:00', '02T23:00')]], [2, [e('02T23:00', '03T02:00')]])).toEqual({ days: 2, qty: 11.5 });
    // on call, and in the office, nobody is away
    expect(one(e('02T05:00', '02T13:30', { type: 'oncall' }), e('02T05:00', '02T13:30', { location: 'office' }))).toBe(0);
    expect(count({ ...daily, kind: 'work', place: null }, [day(1, { entries: [e('02T05:00', '02T13:30', { location: 'office' })] })]).qty).toBe(20.7);
    expect(count({ ...daily, days: 'workdays' }, [day(6, { entries: [e('07T05:00', '07T13:30')] })]).qty).toBe(0);
    expect(describeAllowance(rule(daily))).toBe('je Tag am Ort „Außendienst“ mit mehr als 3 h, je angefangene Stunde ein Zwölftel von 27,60 €');
    const ok = (r: Partial<Allowance>) => allowanceSchema.safeParse(rule({ ...daily, ...r })).success;
    expect([ok({}), ok({ kind: 'work', place: null }), ok({ unit: 'st', amount: null }), ok({ kind: 'night', place: null }), ok({ maxMinutes: 600 })]).toEqual([true, true, false, false, false]);
  });
  it('a tour over the edge of the month brings each month its own hours, and the last night of somebody who leaves', () => {
    const night = { type: 'work', location: 'field', startAt: '2026-03-31T20:00:00.000Z', endAt: '2026-04-01T01:00:00.000Z', breakMinutes: 0, breaks: null } as unknown as Day['entries'][number];
    const last = day(2, { date: '2026-03-31', entries: [night] });
    const first = day(3, { date: '2026-04-01' });
    const daily = rule({ unit: 'eur', amount: 12, minMinutes: 181, twelfths: true });
    expect(countAllowance(daily, [last], DEFAULT_PLACES, { after: first }).qty).toBe(2);
    expect(countAllowance(daily, [first], DEFAULT_PLACES, { before: last }).qty).toBe(3);
    // somebody who leaves has no next month
    expect(countAllowance(daily, [last], DEFAULT_PLACES, { after: { ...first, entries: [{ ...night, startAt: '2026-04-01T06:00:00.000Z', endAt: '2026-04-01T12:00:00.000Z' }] }, leaves: true })).toEqual({ days: 2, qty: 5 });
  });
  it('what a journey pays is not paid twice, and the hours outside of it count', () => {
    const e = (from: string, to: string) => ({ type: 'work', location: 'field', startAt: `2026-03-02T${from}:00.000Z`, endAt: `2026-03-02T${to}:00.000Z`, breakMinutes: 0, breaks: null }) as unknown as Day['entries'][number];
    const daily = rule({ unit: 'eur', amount: 12, minMinutes: 181, twelfths: true });
    const with_ = (from: string, to: string, paid: number | null, ...entries: Day['entries']) => countAllowance(daily, [day(1, { entries })], DEFAULT_PLACES, { journeys: [{ from: `2026-03-02T${from}:00.000Z`, to: `2026-03-02T${to}:00.000Z`, paid: paid === null ? null : { '2026-03-02': paid } }] }).qty;
    // too short to be paid, one that ended in the night, one over the whole tour, one of five hours and the full day, one abroad
    expect(with_('06:00', '08:30', 0, e('11:00', '19:00'))).toBe(8);
    expect(with_('00:00', '01:00', 2.5, e('08:00', '17:00'))).toBe(9);
    expect(with_('05:00', '20:00', 30, e('08:00', '17:00'))).toBe(0);
    expect(with_('01:00', '06:00', 5, e('08:00', '20:00'))).toBe(7);
    expect(with_('00:00', '01:00', null, e('08:00', '17:00'))).toBe(0);
  });
  it('bookings that lie over each other are one tour, and cents are rounded as with journeys', () => {
    const e = (from: string, to: string, more: object = {}) => ({ type: 'work', location: 'field', startAt: `2026-03-02T${from}:00.000Z`, endAt: `2026-03-02T${to}:00.000Z`, breakMinutes: 0, breaks: null, ...more }) as unknown as Day['entries'][number];
    const qty = (amount: number, ...entries: Day['entries']) => countAllowance(rule({ unit: 'eur', amount, minMinutes: 181, twelfths: true }), [day(1, { entries })], DEFAULT_PLACES).qty;
    expect(qty(12, e('05:00', '13:00'), e('05:00', '09:00'), e('09:00', '09:15', { location: 'office' }), e('09:15', '13:00'))).toBe(8);
    expect(qty(32.3, e('05:00', '14:00'))).toBe(24.23);
    // the way between two customers, entered with another place
    expect(qty(12, e('05:00', '07:00'), e('07:00', '07:30', { type: 'travel', location: 'office' }), e('07:30', '10:00'))).toBe(5);
    expect(qty(12, e('05:00', '07:00'), e('07:00', '09:00', { type: 'travel', location: 'office' }), e('09:00', '11:00'))).toBe(6);
    // the way home is not away
    expect(qty(12, e('05:00', '09:00'), e('09:00', '11:00', { type: 'travel', location: 'office' }))).toBe(4);
  });
  it('the allowance of the second shift: only where at least half of the shift lies in its hours', () => {
    const e = (from: string, to: string, more: object = {}) => ({ type: 'work', location: 'office', startAt: `2026-03-${from}:00.000Z`, endAt: `2026-03-${to}:00.000Z`, breakMinutes: 0, breaks: null, ...more }) as unknown as Day['entries'][number];
    const second = rule({ kind: 'hours', place: null, unit: 'h', amount: null, window: { start: '14:00', end: '22:00' }, mostly: true });
    const at = (r: Allowance, ...entries: Day['entries']) => countAllowance(r, [day(1, { entries, workedMinutes: 480 })], DEFAULT_PLACES).qty;
    // in Vienna 14 to 22, clocked a little early, a day shift from 7 to 16, one from 10 to 18, and 18 to 2 which is half of two shifts
    expect(at(second, e('02T13:00', '02T21:00'))).toBe(8);
    expect(at(second, e('02T12:45', '02T21:05', { breakMinutes: 30 }))).toBe(7.83);
    expect(at(second, e('02T06:00', '02T15:00'))).toBe(0);
    expect(at(second, e('02T09:00', '02T17:00'))).toBe(4);
    expect(at(second, e('02T17:00', '03T01:00'))).toBe(4);
    // bookings on several jobs are one shift, and a second duty after hours off is another
    expect(at(second, e('02T06:00', '02T13:30'), e('02T13:30', '02T15:00'))).toBe(0);
    expect(at(second, e('02T13:00', '02T14:00'), e('02T14:30', '02T21:00'))).toBe(7.5);
    expect(at(second, e('02T05:00', '02T08:00'), e('02T14:00', '02T18:00'))).toBe(4);
    // a night that was booked in two parts
    const night = { ...second, window: { start: '22:00', end: '06:00' } };
    expect(countAllowance(night, [day(1, { entries: [e('02T21:00', '02T23:00')], workedMinutes: 120 }), day(2, { entries: [e('02T23:00', '03T05:00')], workedMinutes: 360 })], DEFAULT_PLACES)).toEqual({ days: 1, qty: 8 });
    expect(describeAllowance(second)).toBe('je Schicht, die mindestens zur Hälfte zwischen 14:00 und 22:00 Uhr liegt, gemeldet werden die Stunden in dieser Zeit');
    expect(allowanceSchema.safeParse({ ...second, kind: 'work', window: null }).success).toBe(false);
    // what it costs follows the same rule
    const costs = (startAt: string, endAt: string) => extraMinutes([{ ...second, percent: 10 }], { date: '2026-03-02', location: 'office', startAt: `2026-03-02T${startAt}:00.000Z`, endAt: `2026-03-02T${endAt}:00.000Z`, breakMinutes: 0 }, { tz: 'Europe/Vienna', travelIsWork: true, holidayFactor: () => 0, night: { start: '22:00', end: '06:00' }, places: DEFAULT_PLACES, department: null });
    expect([costs('13:00', '21:00'), costs('06:00', '15:00')]).toEqual([48, 0]);
    // a booking is judged with the others of its shift
    const piece = (from: string, to: string) => ({ date: '2026-03-02', location: 'office' as const, startAt: `2026-03-02T${from}:00.000Z`, endAt: `2026-03-02T${to}:00.000Z`, breakMinutes: 0 });
    const more = (...pieces: Array<ReturnType<typeof piece>>) => pieces.map((p) => extraMinutes([{ ...second, percent: 10 }], { ...p, others: pieces.filter((x) => x !== p) }, { tz: 'Europe/Vienna', travelIsWork: true, holidayFactor: () => 0, night: { start: '22:00', end: '06:00' }, places: DEFAULT_PLACES, department: null }));
    expect(more(piece('06:00', '13:00'), piece('13:00', '15:00'))).toEqual([0, 0]);
    expect(more(piece('11:30', '13:40'), piece('13:40', '20:00'))).toEqual([4, 38]);
  });
  it('a day with a long interruption is a split one, however it was recorded', () => {
    const work = (from: string, to: string, more: object = {}) => ({ type: 'work', location: 'field', startAt: `2026-03-02T${from}:00Z`, endAt: `2026-03-02T${to}:00Z`, breakMinutes: 0, ...more }) as unknown as Day['entries'][number];
    const one = (entries: Day['entries'], more: Partial<Allowance> = {}) => countAllowance(rule({ kind: 'split', place: null, gapMinutes: 90, ...more }), [day(1, { workedMinutes: 480, entries })], DEFAULT_PLACES).days;
    const morning = work('07:00', '11:30');
    expect(one([morning, work('16:30', '20:30')])).toBe(1);
    expect(one([work('16:30', '20:30'), morning])).toBe(1);
    expect([one([morning, work('13:00', '17:00')]), one([morning, work('12:59', '17:00')]), one([morning, work('13:00', '17:00')], { gapMinutes: 91 })]).toEqual([1, 0, 0]);
    // the way between the two parts is work, and a break that was stamped is an interruption
    expect(one([morning, work('11:30', '16:00', { type: 'travel' }), work('16:30', '20:30')])).toBe(0);
    expect(one([work('07:00', '20:30', { breaks: [{ start: '2026-03-02T11:30:00Z', end: '2026-03-02T16:30:00Z' }] })])).toBe(1);
    expect(one([morning])).toBe(0);
    expect(one([morning, work('16:30', '20:30')], { minMinutes: 481 })).toBe(0);
    expect([{}, { gapMinutes: 90 }, { gapMinutes: 90, unit: 'h' }].map((r) => allowanceSchema.safeParse(rule({ kind: 'split', place: null, ...r } as Partial<Allowance>)).success)).toEqual([false, true, false]);
    expect(allowanceSchema.safeParse(rule({ gapMinutes: 90 })).success).toBe(false);
    expect(describeAllowance(rule({ kind: 'split', place: null, gapMinutes: 90, unit: 'eur', amount: 6 }))).toBe('je Tag mit geteiltem Dienst (Pause ab 1,5 h), 6,00 € je Tag');
  });
  it('a change applies from its month on', () => {
    const other = rule({ id: '22222222-2222-4222-8222-222222222222', from: '2026-03' });
    const all = withAllowance([rule(), other], rule({ from: '2026-04', label: 'Montage' }));
    expect(['2025-12', '2026-01', '2026-03', '2026-04'].map((m) => allowancesIn(all, m).map((r) => r.label))).toEqual([[], ['Außendienst'], ['Außendienst', 'Außendienst'], ['Montage', 'Außendienst']]);
    expect(allowancesIn(all).map((r) => r.label)).toEqual(['Montage', 'Außendienst']);
    // set for an earlier month it replaces what was planned after it
    expect(withAllowance(all, rule({ from: '2026-02', label: 'Neu' })).filter((r) => r.id === rule().id).map((r) => r.label)).toEqual(['Außendienst', 'Neu']);
    expect(allowancesOf({ allowances: [rule(), rule()] })).toEqual([]);
  });
  it('is said in one line', () => {
    expect(describeAllowance(rule({ minMinutes: 180, days: 'off', unit: 'eur', amount: 12.5, departmentId: rule().id }), 'Montage')).toBe('je Tag am Ort „Außendienst“ ab 3 h, nur Sa, So und Feiertage, nur Montage, 12,50 € je Tag');
    expect(describeAllowance(rule({ kind: 'oncall', place: null }))).toBe('je Tag Rufbereitschaft, gemeldet wird die Zahl der Tage (Stück)');
  });
  it('only on Sundays and holidays', () => {
    const days = [1, 2, 6, 7].map((w) => day(w, { workedMinutes: 480, holidayFactor: w === 2 ? 1 : w === 1 ? 0.5 : 0 }));
    expect(count({ kind: 'work', place: null, days: 'sunday', unit: 'h' }, days)).toEqual({ days: 2, qty: 16 });
    expect(describeAllowance(rule({ kind: 'work', place: null, days: 'sunday', unit: 'h', percent: 100 }))).toBe('je Arbeitstag, nur Sonntag und Feiertage, gemeldet werden die Stunden, 100 % in den Kosten');
  });
  it('a percentage for the costs only where hours are counted', () => {
    const ok = (r: Partial<Allowance>) => allowanceSchema.safeParse(rule(r)).success;
    expect([ok({ unit: 'h', percent: 50 }), ok({ unit: 'h', percent: 0 }), ok({ percent: 50 }), ok({ unit: 'h', kind: 'oncall', place: null, percent: 50 })]).toEqual([true, false, false, false]);
  });
  it('what a piece of work costs on top, in minutes at the normal rate', () => {
    const night = rule({ kind: 'hours', place: null, window: { start: '20:00', end: '04:00' }, unit: 'h', percent: 50 });
    const early = rule({ id: '22222222-2222-4222-8222-222222222222', kind: 'hours', place: null, window: { start: '04:00', end: '06:00' }, unit: 'h', percent: 25 });
    const sunday = rule({ kind: 'work', place: null, days: 'sunday', unit: 'h', percent: 100 });
    const field = rule({ id: '33333333-3333-4333-8333-333333333333', unit: 'h', percent: 10 });
    const c = { tz: 'Europe/Vienna', travelIsWork: true, holidayFactor: (d: string) => (d === '2026-03-04' ? 1 : 0), night: { start: '22:00', end: '05:00' }, places: DEFAULT_PLACES, department: null as string | null };
    const work = (date: string, from: string, to: string, breakMinutes = 0, location = 'office') => ({ date, startAt: `2026-03-${from}:00.000Z`, endAt: `2026-03-${to}:00.000Z`, breakMinutes, location }) as never;
    const baker = work('2026-03-02', '02T01:00', '02T09:00', 30); // two to ten o'clock
    expect(extraMinutes([night, early], baker, c)).toBe(120 * 0.5 + 120 * 0.25);
    expect(extraMinutes([rule({ kind: 'night', place: null, unit: 'h', percent: 50 })], baker, c)).toBe(90);
    expect(extraMinutes([sunday], work('2026-03-08', '08T07:00', '08T15:30', 30), c)).toBe(480);
    expect(extraMinutes([sunday], work('2026-03-04', '04T07:00', '04T11:00'), c)).toBe(240);
    expect(extraMinutes([sunday, field], baker, c)).toBe(0);
    expect(extraMinutes([field], work('2026-03-02', '02T07:00', '02T12:00', 0, 'field'), c)).toBe(30);
    // without a percentage, for another department, or before it applies: nothing
    expect(extraMinutes([{ ...night, percent: undefined }, { ...early, departmentId: night.id }, { ...early, id: field.id, from: '2026-04' }], baker, c)).toBe(0);
    expect(extraMinutes([{ ...early, departmentId: night.id }], baker, { ...c, department: night.id })).toBe(30);
  });
});
