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
    expect(brief(rota({ start: '08:00', end: '16:00' })).slice(4)).toEqual(['15 08:00-16:00', '16 00:00-00:00', '17 00:00-00:00']);
  });
  it('a week each, in turn, from the weekday of the first day', () => {
    const days = rota({ from: '2027-01-15', weeks: 5, people: ['a', 'b'] });
    expect(days).toHaveLength(35);
    expect([0, 6, 7, 14, 21, 28].map((i) => days[i].userId)).toEqual(['a', 'a', 'b', 'a', 'b', 'a']);
  });
  it('days in a row are one stretch', () => {
    const blocks = dutyBlocks([...rota(), ...rota({ from: '2027-02-01', daysOff: 'none', start: '08:00', end: '16:00' })]);
    expect(blocks.map((b) => dutyText(b))).toEqual(['Mo, 11.1. 17:00 – Mo, 18.1. 08:00', 'Mo, 1.2. – Fr, 5.2., 08:00–16:00']);
    expect(dutyText(dutyBlocks([{ date: '2027-01-11', start: '08:00', end: '16:00' }])[0])).toBe('Mo, 11.1. 08:00–16:00');
  });
});

describe('how much is allowed', () => {
  const days = (from: string, n: number): DutyDay[] => Array.from({ length: n }, (_, i) => ({ date: addDays(from, i), start: '17:00', end: '08:00' }));
  it('ten days a month, or thirty in three months', () => {
    expect(dutyLimits(days('2027-01-04', 10), false).days).toBeUndefined();
    expect(dutyLimits(days('2027-01-04', 11), false).days).toEqual({ month: '2027-01', count: 11, most: 10 });
    expect(dutyLimits([...days('2027-01-22', 10), ...days('2027-02-01', 10)], false).days).toBeUndefined();
    const three = [...days('2027-01-04', 10), ...days('2027-02-01', 10), ...days('2027-03-01', 10)];
    expect(dutyLimits(three, true).days).toBeUndefined();
    expect(dutyLimits([...three, ...days('2027-03-20', 1)], true).days).toEqual({ month: '2027-03', count: 31, most: 30 });
    expect(dutyLimits([...days('2026-12-01', 12), ...three.slice(10), ...days('2027-03-20', 5)], true).days).toBeUndefined();
  });
  it('two weekly rests a month; the night from Saturday counts for Sunday', () => {
    expect(dutyLimits([...days('2027-01-04', 7), ...days('2027-01-24', 1)], false).rests).toBeUndefined();
    expect(dutyLimits(['2027-01-03', '2027-01-09', '2027-01-24'].flatMap((d) => days(d, 1)), false).rests).toEqual({ month: '2027-01', count: 3 });
  });
});
