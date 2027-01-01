import { describe, expect, it } from 'vitest';
import { dutyBlocks, dutyLimits, rotaDays, type DutyDay, type Rota } from '@/domain/oncall';
import { addDays } from '@/domain/time';
import { dutyText } from '@/lib/format';

const rota = (more: Partial<Rota> = {}, holiday = '') => rotaDays({ from: '2027-01-11', weeks: 1, people: ['a'], start: '17:00', end: '08:00', daysOff: 'whole', ...more }, (d) => d === holiday);
const brief = (days: DutyDay[]) => days.map((d) => `${d.date.slice(8)} ${d.start}-${d.end}`);

describe('who is on call when', () => {
  it('nights on working days, around the clock at the weekend, without a hole or an overlap', () => {
    expect(brief(rota())).toEqual(['11 17:00-08:00', '12 17:00-08:00', '13 17:00-08:00', '14 17:00-08:00', '15 17:00-08:00', '16 08:00-08:00', '17 08:00-08:00']);
    expect(brief(rota({}, '2027-01-13'))[2]).toBe('13 08:00-08:00');
    expect(brief(rota({ daysOff: 'same' })).slice(5)).toEqual(['16 17:00-08:00', '17 17:00-08:00']);
    expect(rota({ daysOff: 'none' }, '2027-01-13').map((d) => d.date.slice(8))).toEqual(['11', '12', '14', '15']);
    // a short Friday begins earlier, a holiday on it stays a day off
    expect(brief(rota({ friday: '12:00' })).slice(3, 6)).toEqual(['14 17:00-08:00', '15 12:00-08:00', '16 08:00-08:00']);
    expect(brief(rota({ friday: '12:00' }, '2027-01-15'))[4]).toBe('15 08:00-08:00');
    expect(dutyText(rota({ friday: '12:00' }))).toContain('Mo–Do 17:00–08:00, Fr 12:00–08:00');
    expect(brief(rota({ start: '08:00', end: '16:00' })).slice(4)).toEqual(['15 08:00-16:00', '16 00:00-00:00', '17 00:00-00:00']);
  });
  it('a week each, in turn, from the weekday of the first day', () => {
    const days = rota({ from: '2027-01-15', weeks: 5, people: ['a', 'b'] });
    expect(days).toHaveLength(35);
    expect([0, 6, 7, 14, 21, 28].map((i) => days[i].userId)).toEqual(['a', 'a', 'b', 'a', 'b', 'a']);
  });
  it('a duty only every few days, as pharmacies take turns in a town, with the next person each time', () => {
    const days = rota({ weeks: 3, people: ['a', 'b', 'c'], every: 5 });
    expect(days.map((d) => `${d.date.slice(5)} ${d.userId}`)).toEqual(['01-11 a', '01-16 b', '01-21 c', '01-26 a', '01-31 b']);
    expect(brief(days).slice(0, 2)).toEqual(['11 17:00-08:00', '16 08:00-08:00']);
    // every day somebody else; whoever would have a day off in between does not lose the turn
    expect(rota({ people: ['a', 'b'], every: 1, daysOff: 'none' }, '2027-01-12').map((d) => d.date.slice(8) + d.userId)).toEqual(['11a', '13b', '14a', '15b']);
  });
  it('days in a row are one stretch', () => {
    const blocks = dutyBlocks([...rota(), ...rota({ from: '2027-02-01', daysOff: 'none', start: '08:00', end: '16:00' })]);
    expect(blocks.map((b) => dutyText(b.days))).toEqual(['Mo, 11.1. – So, 17.1.: Mo–Fr 17:00–08:00, Sa, So 08:00–08:00 (24 h)', 'Mo, 1.2. – Fr, 5.2., 08:00–16:00']);
    expect(dutyText([{ date: '2027-01-11', start: '08:00', end: '16:00' }])).toBe('Mo, 11.1. 08:00–16:00');
    expect(dutyText([{ date: '2027-01-16', start: '08:00', end: '08:00' }])).toBe('Sa, 16.1. 08:00–08:00 (24 h)');
  });
  it('hours that change are said for the weekdays they are for', () => {
    expect(dutyText(rota({ start: '08:00', end: '16:00' }))).toBe('Mo, 11.1. – So, 17.1.: Mo–Fr 08:00–16:00, Sa, So 00:00–00:00 (24 h)');
    expect(dutyText(rota({ weeks: 2 }))).toBe('Mo, 11.1. – So, 24.1.: Mo–Fr 17:00–08:00, Sa, So 08:00–08:00 (24 h)');
    // the second week is another one
    expect(dutyText(rota({ weeks: 2 }, '2027-01-20'))).toBe('Mo, 11.1. – So, 17.1.: Mo–Fr 17:00–08:00, Sa, So 08:00–08:00 (24 h); Mo, 18.1. – So, 24.1.: Mo, Di, Do, Fr 17:00–08:00, Mi, Sa, So 08:00–08:00 (24 h)');
  });
});

describe('how much is allowed', () => {
  const days = (from: string, n: number): DutyDay[] => Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), start: '17:00', end: '08:00' }));
  it('ten days a month, or thirty in three months', () => {
    expect(dutyLimits(days('2027-01-04', 10), false)).toEqual({ most: 10, days: [], rests: [] });
    expect(dutyLimits(days('2027-01-04', 11), false).days).toEqual([{ month: '2027-01', count: 11 }]);
    expect(dutyLimits([...days('2027-01-22', 10), ...days('2027-02-01', 10)], false).days).toEqual([]);
    const three = [...days('2027-01-04', 10), ...days('2027-02-01', 10), ...days('2027-03-01', 10)];
    expect(dutyLimits(three, true).days).toEqual([]);
    expect(dutyLimits([...three, ...days('2027-03-20', 1)], true).days).toEqual([{ month: '2027-03', count: 31 }]);
    expect(dutyLimits([...days('2026-12-01', 12), ...three.slice(10), ...days('2027-03-20', 5)], true).days).toEqual([]);
  });
  it('every month that the planned days count in, and no other', () => {
    const [november, january] = [days('2026-11-01', 26), days('2027-01-04', 28)];
    expect(dutyLimits([...november, ...january], false, january).days).toEqual([{ month: '2027-01', count: 28 }]);
    // what is known of March goes over because of January
    const march = days('2027-03-01', 5);
    expect(dutyLimits([...january, ...march], true, january).days).toEqual([{ month: '2027-03', count: 33 }]);
    expect(dutyLimits([...january, ...march], true, days('2027-04-01', 1)).days).toEqual([]);
  });
  it('two weekly rests a month; the night from Saturday counts for Sunday', () => {
    expect(dutyLimits([...days('2027-01-04', 7), ...days('2027-01-24', 1)], false).rests).toEqual([]);
    expect(dutyLimits(['2027-01-03', '2027-01-09', '2027-01-24'].flatMap((d) => days(d, 1)), false).rests).toEqual([{ month: '2027-01', count: 3 }]);
  });
});
