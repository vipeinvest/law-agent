import { describe, expect, it } from 'vitest';
import { describeStaffing, joinGaps, openForGap, shiftsForGap, shiftsForGaps, staffingGaps, type StaffingRule } from '@/domain/staffing';

const MONDAY = '2027-03-01';
const rule = (more: Partial<StaffingRule> = {}): StaffingRule => ({ id: 'r', departmentId: null, projectId: null, days: [1], holidays: false, start: '09:00', end: '18:00', people: 1, ...more });
const at = (date: string, start: string, end: string) => ({ date, start, end });
const gaps = (r: StaffingRule, shifts: Array<ReturnType<typeof at>>, holidays: string[] = []) => staffingGaps(r, MONDAY, shifts, new Set(holidays)).map((g) => `${g.date} ${g.start}-${g.end} ${g.missing}`);

describe('where fewer people are planned than are needed', () => {
  it('finds the hours at the edges and between two shifts', () => {
    expect(gaps(rule(), [])).toEqual(['2027-03-01 09:00-18:00 1']);
    expect(gaps(rule(), [at(MONDAY, '08:00', '12:00'), at(MONDAY, '13:00', '17:30')])).toEqual(['2027-03-01 12:00-13:00 1', '2027-03-01 17:30-18:00 1']);
    expect(gaps(rule(), [at(MONDAY, '08:00', '13:00'), at(MONDAY, '13:00', '18:00')])).toEqual([]);
  });
  it('says for each person who is missing from when to when, as it takes one shift to fill it', () => {
    expect(gaps(rule({ people: 3 }), [at(MONDAY, '09:00', '18:00')])).toEqual(['2027-03-01 09:00-18:00 2']);
    expect(gaps(rule({ people: 2 }), [at(MONDAY, '12:00', '18:00')])).toEqual(['2027-03-01 09:00-12:00 1', '2027-03-01 09:00-18:00 1']);
  });
  it('goes on over midnight and into the next week', () => {
    const night = rule({ days: [1, 7], start: '22:00', end: '06:00' });
    expect(gaps(night, [at(MONDAY, '18:00', '02:00')])).toEqual(['2027-03-02 02:00-06:00 1', '2027-03-07 22:00-06:00 1']);
    expect(gaps(night, [at(MONDAY, '22:00', '06:00'), at('2027-03-07', '20:00', '00:00'), at('2027-03-08', '00:00', '08:00')])).toEqual([]);
  });
  it('around the clock: twelve hours each, the first of them from the week before', () => {
    const always = rule({ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '00:00', holidays: true });
    const days = Array.from({ length: 8 }, (_, i) => new Date(Date.UTC(2027, 1, 28 + i)).toISOString().slice(0, 10));
    const all = days.flatMap((d) => [at(d, '06:00', '18:00'), at(d, '18:00', '06:00')]);
    expect(gaps(always, all)).toEqual([]);
    // one night is missing: one gap, not two at midnight
    expect(gaps(always, all.filter((x) => !(x.date === '2027-03-03' && x.start === '18:00')))).toEqual(['2027-03-03 18:00-06:00 1']);
    // nobody at all: one a day
    expect(gaps(always, [])).toHaveLength(7);
    expect(gaps(always, [])[6]).toBe('2027-03-07 00:00-00:00 1');
  });
  it('around the clock with a change at six: a week of shifts from six to six', () => {
    const always = rule({ days: [1, 2, 3, 4, 5, 6, 7], start: '06:00', end: '06:00', holidays: true });
    const missing = staffingGaps(always, MONDAY, [], new Set());
    expect(missing).toHaveLength(7);
    expect(shiftsForGaps(missing).map((x) => [x.start, x.end, x.dates.length])).toEqual([['06:00', '18:00', 7], ['18:00', '06:00', 7]]);
    expect(describeStaffing(always)).toBe('täglich rund um die Uhr ab 06:00, 1 Person');
  });
  it('leaves out public holidays unless they are meant as well', () => {
    expect(gaps(rule({ days: [1, 2] }), [], [MONDAY])).toEqual(['2027-03-02 09:00-18:00 1']);
    expect(gaps(rule({ holidays: true }), [], [MONDAY])).toHaveLength(1);
  });
  it('suggests a shift that somebody may work', () => {
    const day = { date: MONDAY };
    expect(shiftsForGap({ ...day, start: '22:00', end: '04:00' })).toEqual([{ ...day, start: '22:00', end: '04:00', breakMinutes: 0 }]);
    // nobody works for more than twelve hours
    expect(shiftsForGap({ ...day, start: '18:00', end: '18:00' })).toEqual([{ ...day, start: '18:00', end: '06:00', breakMinutes: 30 }, { date: '2027-03-02', start: '06:00', end: '18:00', breakMinutes: 30 }]);
    // eleven hours are the most on a farm
    expect(shiftsForGap({ ...day, start: '06:00', end: '18:00' }, () => 660).map((x) => `${x.start}-${x.end}`)).toEqual(['06:00-12:00', '12:00-18:00']);
    expect(shiftsForGap({ ...day, start: '06:00', end: '17:30' }, () => 660)).toHaveLength(1);
    expect(shiftsForGap({ ...day, start: '07:00', end: '20:00' }).map((x) => `${x.start}-${x.end}`)).toEqual(['07:00-13:30', '13:30-20:00']);
  });
  it('a whole week is written out with one entry for the same times', () => {
    const always = rule({ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '00:00', holidays: true, people: 2 });
    const all = shiftsForGaps(staffingGaps(always, MONDAY, [at('2027-03-07', '12:00', '00:00')], new Set()));
    expect(all.map((x) => `${x.start}-${x.end} x${x.missing} ${x.dates.length}`)).toEqual(['00:00-12:00 x2 7', '12:00-00:00 x2 6', '12:00-00:00 x1 1']);
  });
  it('reads as people would say it', () => {
    expect(describeStaffing(rule({ days: [1, 2, 3, 4, 5], people: 2 }))).toBe('Mo–Fr 09:00–18:00, 2 Personen, nicht an Feiertagen');
    expect(describeStaffing(rule({ days: [1, 2, 3, 4, 5, 6, 7], start: '00:00', end: '00:00', holidays: true }))).toBe('täglich rund um die Uhr, 1 Person');
    expect(describeStaffing(rule({ days: [1, 3, 6], holidays: true, qualification: 'Erste Hilfe' }))).toBe('Mo, Mi, Sa 09:00–18:00, 1 Person mit „Erste Hilfe“');
    expect(describeStaffing(rule({ days: [1, 3, 6], holidays: true }))).toBe('Mo, Mi, Sa 09:00–18:00, 1 Person');
  });
});
describe('a qualification is added to an open shift that stands there already', () => {
  const r = rule({ projectId: 'p', qualificationId: 'aid', start: '00:00', end: '00:00' });
  const gap = { ruleId: r.id, date: '2027-03-01', start: '00:00', end: '00:00', missing: 1 };
  const x = (id: string, start: string, end: string, more: object = {}) => ({ id, date: '2027-03-01', start, end, projectId: 'p', countsFor: null, needs: [] as string[], ...more });
  const ids = (open: ReturnType<typeof x>[], more: object = {}) => openForGap({ ...gap, ...more }, r, open).map((k) => k.id);
  it('when it covers the whole gap', () => {
    expect(ids([x('a', '00:00', '12:00'), x('b', '12:00', '00:00'), x('c', '12:00', '00:00')])).toEqual(['a', 'b']);
    expect(ids([x('a', '18:00', '06:00')], { start: '18:00', end: '06:00' })).toEqual(['a']);
  });
  it('and not when a part is missing, it is elsewhere or asks for it already', () => {
    expect(ids([x('a', '00:00', '12:00')])).toEqual([]);
    expect(ids([x('a', '18:00', '06:00', { projectId: 'other' })], { start: '18:00', end: '06:00' })).toEqual([]);
    expect(ids([x('a', '18:00', '06:00', { needs: ['aid'] })], { start: '18:00', end: '06:00' })).toEqual([]);
    expect(openForGap(gap, { ...r, qualificationId: null }, [x('a', '00:00', '12:00'), x('b', '12:00', '00:00')])).toEqual([]);
  });
});

describe('gaps that one person fills', () => {
  const rule = (id: string, more: object = {}) => ({ id, departmentId: 'sun', projectId: null, days: [1, 2, 3, 4, 5], holidays: false, start: '07:00', end: '16:00', people: 2, qualificationId: null, qualification: null, ...more });
  const all = rule('all');
  const teacher = rule('teacher', { start: '08:00', end: '14:00', people: 1, qualificationId: 'q', qualification: 'Pädagogin' });
  const gap = (r: ReturnType<typeof rule>, start: string, end: string, missing = 1, date = '2027-01-11') => ({ ruleId: r.id, rule: r, date, start, end, missing });
  const said = (gaps: ReturnType<typeof gap>[]) => joinGaps(gaps).map((g) => [g.date.slice(8), g.start, g.end, g.missing, g.ruleId, g.part && `${g.part.start}-${g.part.end}`].filter((x) => x !== undefined).join(' '));

  it('joins an hour before and after to one shift, with the qualification for the time it is asked for', () => {
    expect(said([gap(all, '07:00', '08:00'), gap(all, '13:00', '16:00'), gap(all, '14:00', '16:00'), gap(teacher, '08:00', '14:00')])).toEqual(['11 07:00 16:00 1 teacher 08:00-14:00', '11 13:00 16:00 1 all']);
    expect(said([gap(all, '07:00', '08:00', 2), gap(teacher, '08:00', '14:00', 1)])).toEqual(['11 07:00 08:00 1 all', '11 07:00 14:00 1 teacher 08:00-14:00']);
  });
  it('keeps apart what is a shift of its own, lies elsewhere, asks for two things or would get too long', () => {
    const nurse = rule('nurse', { qualificationId: 'n' });
    for (const two of [
      [gap(all, '06:00', '10:00'), gap(all, '10:00', '14:00')],
      [gap(all, '07:00', '08:00'), gap(rule('moon', { departmentId: 'moon' }), '08:00', '14:00')],
      [gap(nurse, '07:00', '08:00'), gap(teacher, '08:00', '14:00')],
      [gap(all, '06:00', '08:00'), gap(all, '08:00', '17:00')],
      [gap(all, '07:00', '08:00'), gap(all, '09:00', '12:00')],
      [gap(all, '07:00', '08:00'), gap(all, '08:00', '12:00', 1, '2027-01-12')],
    ])
      expect(said(two)).toEqual(two.map((g) => `${g.date.slice(8)} ${g.start} ${g.end} 1 ${g.ruleId}`).sort());
  });
  it('a gap around the clock and one over midnight stay as they are', () => {
    expect(said([gap(all, '06:00', '06:00')])).toEqual(['11 06:00 06:00 1 all']);
    expect(said([gap(all, '20:00', '22:00'), gap(all, '22:00', '04:00')])).toEqual(['11 20:00 04:00 1 all']);
  });
});
