import { describe, expect, it } from 'vitest';
import { budgetPercent, sumOfBudgets, summarizeLaborPlan } from '@/domain/budget';
import { budgetFor, costReport, dayKey, parseEuro, type CostDepartment, type CostPerson, type MinutesByDay } from '@/domain/costs';

const DAYS = ['2027-02-01', '2027-02-02', '2027-02-03', '2027-02-04', '2027-02-05', '2027-02-06', '2027-02-07'];
const dep = (id: string, weeklyBudget: number | null = null): CostDepartment => ({ id, name: id, costCenter: null, weeklyBudget });
const person = (id: string, departmentId: string | null, rate: number | null = 20): CostPerson => ({ id, name: id, departmentId, rate });
const days = (o: Record<string, Record<string, number>>): MinutesByDay => new Map(Object.entries(o).map(([id, d]) => [id, new Map(Object.entries(d).map(([day, h]) => [`2027-02-0${day}`, h * 60]))]));
const report = (o: Partial<Parameters<typeof costReport>[0]>) => costReport({ people: [person('eva', 'Küche')], departments: [dep('Küche')], plan: days({}), worked: days({}), unbooked: days({}), away: days({}), running: new Set(), days: DAYS, today: '2027-02-03', weeklyBudget: null, ...o });

describe('labour costs, plan against bookings', () => {
  it('counts bookings up to yesterday and the plan from today on', () => {
    const [k] = report({ plan: days({ eva: { 1: 8, 2: 8, 3: 8, 4: 8 } }), worked: days({ eva: { 1: 9, 2: 7.5 } }) }).rows;
    expect(k).toMatchObject({ plan: { minutes: 1920, cost: 640 }, planned: { cost: 320 }, actual: { minutes: 990, cost: 330 }, forecast: { minutes: 1950, cost: 650 }, unbooked: 0 });
  });
  it('says how much was worked on days without a shift', () => {
    expect(report({ plan: days({ eva: { 1: 8 } }), worked: days({ eva: { 1: 9, 2: 3 } }) }).rows[0]).toMatchObject({ actual: { cost: 240 }, unplanned: { minutes: 180, cost: 60 } });
  });
  it('today counts with whatever is more, and yesterday without a booking as nothing', () => {
    const worked = days({ eva: { 3: 10 } });
    expect(report({ plan: days({ eva: { 2: 8, 3: 8 } }), worked, unbooked: days({ eva: { 2: 8 } }) }).rows[0]).toMatchObject({ actual: { cost: 0 }, forecast: { minutes: 600 }, unbooked: 480 });
    expect(report({ plan: days({ eva: { 3: 8 } }), worked: days({ eva: { 3: 2 } }) }).rows[0].forecast.minutes).toBe(480);
  });
  it('a week that is over holds only what was worked, one to come only the plan', () => {
    const o = { plan: days({ eva: { 1: 8 } }), worked: days({ eva: { 1: 6 } }) };
    expect(report({ ...o, today: '2027-02-08' }).rows[0].forecast.cost).toBe(120);
    expect(report({ plan: o.plan, today: '2027-01-20' }).rows[0]).toMatchObject({ planned: { minutes: 0 }, actual: { minutes: 0 }, forecast: { cost: 160 } });
  });
  it('people without a rate count in hours and are named, without a department they have a row of their own', () => {
    const r = report({ people: [person('eva', 'Küche', null), person('tom', null), person('ida', 'gelöscht')], plan: days({ eva: { 4: 8 }, tom: { 4: 4 }, ida: { 4: 4 } }) });
    expect(r.rows.map((x) => [x.department?.name ?? null, x.people.map((p) => p.name), x.forecast.minutes, x.forecast.cost])).toEqual([['Küche', ['eva'], 480, 0], [null, ['tom', 'ida'], 480, 160]]);
    expect(r.unrated).toEqual([{ id: 'eva', name: 'eva', gone: false }]);
    expect(r.total).toMatchObject({ forecast: { minutes: 960, cost: 160 } });
  });
  it('a department without anybody at work still shows its budget', () => {
    expect(report({ departments: [dep('Küche', 500)] }).rows).toMatchObject([{ budget: 500, status: 'ok', people: [] }]);
  });
  it('budgets go by days, and those of the departments only add up when each has one', () => {
    const plan = days({ eva: { 4: 10 }, tom: { 4: 10 } });
    const people = [person('eva', 'Küche'), person('tom', 'Service')];
    const two = (a: number | null, b: number | null, more = {}) => report({ people, plan, departments: [dep('Küche', a), dep('Service', b)], ...more });
    expect(two(190, 300)).toMatchObject({ rows: [{ status: 'over' }, { status: 'ok' }], total: { budget: 490, status: 'ok' } });
    expect(two(190, null).total).toMatchObject({ budget: null, status: 'none' });
    expect(two(190, null, { weeklyBudget: 420 }).total).toMatchObject({ budget: 420, status: 'tight' });
    expect(budgetFor(700, 31)).toBe(3100);
    expect(budgetFor(null, 7)).toBeNull();
  });
  it('a night shift that is still going on counts as planned, not as missing', () => {
    const o = { plan: days({ eva: { 2: 8 } }), running: new Set([dayKey('eva', '2027-02-02')]) };
    expect(report(o).rows[0]).toMatchObject({ planned: { minutes: 0 }, forecast: { minutes: 480, cost: 160 }, unbooked: 0 });
  });
  it('shifts on days off are named and cost nothing', () => {
    const r = report({ away: days({ eva: { 4: 8 } }) });
    expect(r.rows[0]).toMatchObject({ away: 480, forecast: { cost: 0 }, plannedUntil: null, people: [{ name: 'eva' }] });
  });
  it('says up to which day there is a plan', () => {
    const r = report({ people: [person('eva', 'Küche'), person('tom', null)], plan: days({ eva: { 1: 8, 4: 8 }, tom: { 1: 8, 5: 8 } }) });
    expect([r.rows[0].plannedUntil, r.total.plannedUntil]).toEqual(['2027-02-04', '2027-02-05']);
    expect(report({ plan: days({ eva: { 1: 8 } }) }).total.plannedUntil).toBeNull();
  });
  it('a rate of 0 is a rate', () => {
    const r = report({ people: [person('eva', null, 0)], plan: days({ eva: { 4: 8 } }) });
    expect([r.unrated, r.total.forecast]).toEqual([[], { minutes: 480, cost: 0, surcharge: 0 }]);
    expect(summarizeLaborPlan([{ userId: 'eva', date: '2027-02-04', start: '08:00', end: '16:00', breakMinutes: 0 }], { eva: 0 }).uncosted).toEqual([]);
  });
  it('sums to the cent', () => {
    const r = report({ people: ['a', 'b', 'c'].map((id) => person(id, null, 0.1)), plan: days({ a: { 4: 1 }, b: { 4: 1 }, c: { 4: 1 } }) });
    expect(r.total.forecast.cost).toBe(0.3);
  });
});

it.each([['1500', 1500], ['1.500', 1500], ['1.500,50', 1500.5], ['1500,5', 1500.5], ['1500.5', 1500.5], ['€ 12.345.678', 12345678], ['0', 0], ['', null], ['abc', null], ['1,5,5', null], ['1.50,3', null], ['-5', null], ['1.5000', null]])('reads the amount %s', (text, value) => {
  expect(parseEuro(text)).toBe(value);
});

it.each([[1100, 1000, '110 %'], [2200, 2000, '110 %'], [570, 1000, '57 %'], [2709, 2700, 'über 100 %'], [2695, 2700, 'knapp 100 %'], [500, 500, '100 %'], [0, 500, '0 %']])('%d of %d is %s', (cost, budget, text) => {
  expect(budgetPercent(cost, budget)).toBe(text);
});

it('budgets of departments add up when everybody at work is in one that has a budget', () => {
  const list = [{ id: 'a', weeklyBudget: 100 }, { id: 'b', weeklyBudget: 50.5 }, { id: 'c', weeklyBudget: null }];
  expect(sumOfBudgets(list, ['a', 'b', 'a'])).toBe(150.5);
  expect(sumOfBudgets(list, ['a', 'c'])).toBeNull();
  expect(sumOfBudgets(list, ['a', null])).toBeNull();
  expect(sumOfBudgets([], [])).toBeNull();
});
