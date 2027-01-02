import { expect, it } from 'vitest';
import { planCodes, type Codes } from '@/domain/plan-codes';

const grid = (text: string) => text.split('\n').map((l) => l.split(';'));
const read = (text: string, known: Partial<Codes> = {}) => {
  const r = planCodes(grid(text), { given: {}, saved: {}, templates: [], ...known });
  return { text: r.lines.map((l) => l.join(';')).join('\n'), codes: r.codes.map((c) => [c.code, c.times, ...(c.label ? [c.label] : [])]), ask: r.ask };
};
const PLAN = 'Name;Mo;Di;Mi;Do;Fr;Sa;So\nAnna;F;F;S;S;;N;N\nBert;S;S;F;F;U;;\nCem;N;N;N;frei;;F;F';

it('asks for the times of the letters a plan does not explain', () => {
  const r = read(PLAN);
  expect(r).toMatchObject({ ask: true, codes: [['F', ''], ['S', ''], ['N', '']] });
});
it('puts the times in where they are known', () => {
  const r = read(PLAN, { given: { F: '6-14', S: '14-22', N: '22-6' } });
  expect(r.ask).toBe(false);
  expect(r.text).toBe('Name;Mo;Di;Mi;Do;Fr;Sa;So\nAnna;06:00-14:00;06:00-14:00;14:00-22:00;14:00-22:00;;22:00-06:00;22:00-06:00\nBert;14:00-22:00;14:00-22:00;06:00-14:00;06:00-14:00;U;;\nCem;22:00-06:00;22:00-06:00;22:00-06:00;frei;;06:00-14:00;06:00-14:00');
  // what was said last time, in small letters as well
  expect(read(PLAN.replace('Anna;F', 'Anna;f'), { saved: { F: '06:00-14:00', S: '14:00-22:00', N: '22:00-06:00' } })).toMatchObject({ ask: false });
  // both parts of a day
  expect(read('Name;Mo;Di;Mi\nAnna;G;G;G', { given: { G: '8-12 und 16-20' } }).text).toBe('Name;Mo;Di;Mi\nAnna;08:00-12:00 und 16:00-20:00;08:00-12:00 und 16:00-20:00;08:00-12:00 und 16:00-20:00');
});
it('reads the legend of the plan, wherever it stands, and leaves it out of the people', () => {
  for (const legend of ['F = 6:00 - 14:00\nS = 14:00 - 22:00\nN = 22:00 - 6:00', 'F: 6-14, S: 14-22, N: 22-6', 'F=6-14;S=14-22;N=22-6', 'F;6:00-14:00;;S;14:00-22:00;;N;22:00-06:00', 'Legende: F Frühdienst 6-14 Uhr, S Spätdienst 14-22 Uhr, N Nachtdienst 22-6 Uhr', 'Frühdienst (F) 06.00-14.00 / Spätdienst (S) 14.00-22.00 / Nachtdienst (N) 22.00-06.00']) {
    for (const text of [`${PLAN}\n\n${legend}`, `${legend}\n${PLAN}`]) {
      const r = read(text);
      expect([legend, r.ask, r.codes.map((c) => c.slice(0, 2))]).toEqual([legend, false, [['F', '06:00-14:00'], ['S', '14:00-22:00'], ['N', '22:00-06:00']]]);
      expect(r.text.split('\n').filter((l) => l.replace(/;/g, ''))).toHaveLength(4);
    }
  }
  // a legend without times still says what a letter is called
  expect(read(`${PLAN}\nF = Frühdienst\nS = Spätdienst\nN = Nachtdienst`)).toMatchObject({ ask: true, codes: [['F', '', 'Frühdienst'], ['S', '', 'Spätdienst'], ['N', '', 'Nachtdienst']] });
});
it('what is typed goes before the legend, the legend before last time', () => {
  const text = `${PLAN}\nF = 7-15`;
  expect(read(text, { saved: { F: '6-14', S: '14-22', N: '22-6' } }).codes[0]).toEqual(['F', '07:00-15:00']);
  expect(read(text, { given: { F: '5-13' }, saved: { S: '14-22', N: '22-6' } }).codes[0]).toEqual(['F', '05:00-13:00']);
});
it('takes the templates of the roster where only one fits', () => {
  const templates = [{ name: 'Früh', times: '06:00-14:00' }, { name: 'Spät', times: '14:00-22:00' }, { name: 'N', times: '22:00-06:00' }, { name: 'Service', times: '10:00-15:00' }];
  // "S" may be either
  expect(read(PLAN, { templates })).toMatchObject({ ask: true, codes: [['F', '06:00-14:00'], ['S', ''], ['N', '22:00-06:00']] });
  expect(read(PLAN.replace(/S/g, 'SD').replace('SDa;SDo', 'Sa;So'), { templates: templates.slice(0, 3).map((t) => (t.name === 'N' ? t : { ...t, name: `${t.name}dienst` })) })).toMatchObject({ ask: false, codes: [['F', '06:00-14:00'], ['SD', '14:00-22:00'], ['N', '22:00-06:00']] });
});
it('a letter with nothing typed is no shift, and one that is no time is asked again', () => {
  const r = read(PLAN, { given: { F: '6-14', S: '', N: 'frei' } });
  expect([r.ask, r.text.split('\n')[1]]).toEqual([false, 'Anna;06:00-14:00;06:00-14:00;frei;frei;;frei;frei']);
  const again = planCodes(grid(PLAN), { given: { F: 'früh', S: '14-22', N: '25-30' }, saved: {}, templates: [] });
  expect([again.ask, again.codes.map((c) => [c.code, c.times, !!c.unread])]).toEqual([true, [['F', 'früh', true], ['S', '14:00-22:00', false], ['N', '25-30', true]]]);
});
it('leaves alone what is no plan with letters', () => {
  for (const text of [
    'Name;Mo;Di;Mi;Do\nAli;7-15;F;f;7-15\nEva;U;7-15;7-15;F', // free next to times
    'Name;Mo;Di;Mi;Do\nAli;7-15;F;7-15;7-15\nEva;S;7-15;7-15;7-15', // one or two letters in a plan with times stay a remark
    'Name;Mo;Di;Mi;Do\nAli;x;x;;x\nEva;U;K;ZA;x',
    'Name;Mo;Di;Mi;Do\nAli;BS;BS;;\nEva;frei;frei;;',
    'Name;Std;Arbeitstage\nAli;40;Mo-Fr',
    'Name;Vertrag;Std\nAli;VZ;40\nEva;TZ;20',
  ]) expect(read(text)).toEqual({ text, codes: [], ask: false });
});
it('letters for a duty next to times are put in when they are known', () => {
  expect(read('Name;Mo;Di;Mi;Do\nAli;7-15;S;7-15;7-15\nS = 14-22').text.trim()).toBe('Name;Mo;Di;Mi;Do\nAli;7-15;14:00-22:00;7-15;7-15');
});
it('a cross is a day off among letters', () => {
  expect(read('Name;Mo;Di;Mi;Do\nAli;F;F;x;X\nEva;x;F;F;F', { given: { F: '6-14' } }).text).toBe('Name;Mo;Di;Mi;Do\nAli;06:00-14:00;06:00-14:00;frei;frei\nEva;frei;06:00-14:00;06:00-14:00;06:00-14:00');
});
it('a person called like a letter stays a person', () => {
  const r = read('Name;Mo;Di;Mi;Do\nF. Huber;F;F;S;S\nS;S;S;F;F\nEva;F;S;F;S', { given: { F: '6-14', S: '14-22' } });
  expect(r.text.split('\n').map((l) => l.split(';')[0])).toEqual(['Name', 'F. Huber', 'S', 'Eva']);
});
it('more than twelve kinds are something else, and long lines hold nobody up', () => {
  const many = 'ABCDEFGHIJLMNOP'.split('').map((c) => `Person ${c};${c};${c};${c};${c}`).join('\n');
  expect(read(`Name;Mo;Di;Mi;Do\n${many}`).codes).toEqual([]);
  const start = Date.now();
  read(`${PLAN}\n${'F '.repeat(50_000)}\n${'F = '.repeat(20_000)}\nF${' '.repeat(100_000)}6`);
  expect(Date.now() - start).toBeLessThan(400);
});
it('a legend beside the plan is read and goes, a remark stays', () => {
  const r = read('Station 1;Mo;Di;Mi;Do;Fr;Sa;So;;Legende\nHuber Maria;T;T;;T;;N;N;;T = Tagdienst 7:00-19:00\nBauer Eva;;N;N;;T;T;;;N = Nachtdienst 19:00-7:00\nMoser Jan;T;;T;T;;U;U;;U = Urlaub\nLang Pia;T;T;;;;;;;kommt später');
  expect([r.ask, r.codes.map((c) => c[1])]).toEqual([false, ['07:00-19:00', '19:00-07:00']]);
  const lines = r.text.split('\n').map((l) => l.split(';'));
  expect(lines.map((l) => l[9] ?? '')).toEqual(['', '', '', '', 'kommt später']);
  expect(lines[3].slice(0, 8)).toEqual(['Moser Jan', '07:00-19:00', '', '07:00-19:00', '07:00-19:00', '', 'Urlaub', 'Urlaub']);
});
it('the legend says which letters are days off', () => {
  const r = read('Name;Mo;Di;Mi;Do;Fr\nAnna;D;D;R;B;E\nD = 8-16, R = Ruhetag, B = Berufsschule, E = Erholungsurlaub');
  expect([r.ask, r.codes, r.text.split('\n')[1]]).toEqual([false, [['D', '08:00-16:00']], 'Anna;08:00-16:00;08:00-16:00;frei;BS;Urlaub']);
});
it('the letters for days off in the legend are no people', () => {
  const r = read(`${PLAN}\n\nF;6-14\nS;14-22\nN;22-6\nU;Urlaub\nK;Krankenstand`);
  expect(r.text.split('\n').filter((l) => l.replace(/;/g, ''))).toHaveLength(4); // also where nobody is ill
  expect(read(`${PLAN.replace('frei', 'K')}\n\nF;6-14\nS;14-22\nN;22-6\nU;Urlaub\nK;Krankenstand`).text.split('\n').filter((l) => l.replace(/;/g, ''))).toHaveLength(4);
});
const KNOWN = { F: '06:00-14:00', S: '14:00-22:00', N: '22:00-06:00' };
const HEAD = 'Name;Mo;Di;Mi;Do;Fr;Sa;So';
it('a cell with more than a letter keeps its person, and the letter its meaning', () => {
  const r = read(`${HEAD}\nAnna Huber;F;F;S 14-20;S;F;;\nBert Maier;S;S;F;F;S;;\nCem Yilmaz;N;N;N;;;N;N`, { saved: KNOWN });
  expect(r.text.split('\n')[1]).toBe('Anna Huber;06:00-14:00;06:00-14:00;14:00-20:00;14:00-22:00;06:00-14:00;;');
  expect(r.codes).toEqual([['F', '06:00-14:00'], ['S', '14:00-22:00'], ['N', '22:00-06:00']]);
  const course = read(`${HEAD}\nAnna Huber;F;Schulung 9-17;F;F;;;\nBert Maier;S;S;F;F;S;;`, { saved: KNOWN });
  expect([course.codes[0], course.text.split('\n')[1].split(';')[2]]).toEqual([['F', '06:00-14:00'], 'Schulung 9-17']);
  const few = 'Name;Mo;Di;Mi\nAnna;7-15;7-15;S 14-20\nBert;7-15;S;7-15';
  expect(read(few, { saved: KNOWN }).text.split('\n')[1]).toBe('Anna;7-15;7-15;14:00-20:00');
});
it('lines that count how many are there are nobody', () => {
  const counts = 'Früh;1;1;1;1;1;0;0\nSpät;1;1;1;1;0;0;0\nNacht;1;1;1;0;0;1;1\nGesamt;3;3;3;2;2;1;1';
  expect(read(`${PLAN}\n${counts}`).ask).toBe(true);
  for (const lines of [counts, 'F;1;-;3;1;1;-;-\nS;1;1;1;1;-;-;-', 'Anzahl Früh;1;1;1;1;1;;\nBesetzung;3;3;3;2;2;1;1']) {
    const r = read(`${PLAN}\n${lines}`, { saved: KNOWN });
    expect([lines, r.codes.map((c) => c[1]), r.text.split('\n').filter((l) => l.replace(/;/g, '')).length]).toEqual([lines, Object.values(KNOWN), 4]);
  }
  // somebody with hours among the letters is somebody
  expect(read(`${PLAN}\nMax Muster;8;8;8;8;8;;`, { saved: KNOWN }).text).toContain('Max Muster;8;8;8;8;8;;');
});
it('a remark or a title with a letter and numbers is no legend', () => {
  for (const line of ['Achtung: am Mittwoch S 12-20 wegen Inventur', 'Dienstplan Filiale S 1-3', 'Station N 2 - 4', 'Öffnungszeiten Mo 6-22, Sa 8-20'])
    for (const text of [`${line}\n${PLAN}`, `${PLAN}\n${line}`]) expect([line, read(text, { saved: KNOWN }).codes.map((c) => c[1])]).toEqual([line, Object.values(KNOWN)]);
  // with a sign between them it is one, in a title as well
  expect(read(`Dienstplan KW 5 (F = 6-14, S = 14-22)\n${PLAN}`, { saved: { N: '22-6' } }).codes.map((c) => c[1])).toEqual(Object.values(KNOWN));
});
it('lines of a legend go, also for letters nobody has this week', () => {
  for (const legend of ['U = Urlaub\nK = Krank\nZA = Zeitausgleich', 'F;6-14\nT;8-16\nU;Urlaub\nK;Krank', 'F = 6-14\nT = Tagdienst 8-16', 'U - Urlaub, K - Krank', 'Kürzel;von;bis\nF;06:00;14:00\nS;14:00;22:00\nT;8:00;16:00', 'Frühdienst;F;6-14\nSpätdienst;S;14-22']) {
    const r = read(`${PLAN}\n\n${legend}`, { saved: KNOWN });
    expect([legend, r.ask, r.codes.map((c) => c[1]), r.text.split('\n').filter((l) => l.replace(/;/g, '')).length]).toEqual([legend, false, Object.values(KNOWN), 4]);
  }
  // somebody with a short name right above it stays
  expect(read(`${PLAN}\nAl;8-16\nF = 6-14`, { saved: KNOWN }).text).toContain('Al;8-16');
});
it('a legend may have the time before the letter', () => {
  expect(read(`${PLAN}\n\n06:00-14:00;F;14:00-22:00;S;22:00-06:00;N`).codes).toEqual([['F', '06:00-14:00'], ['S', '14:00-22:00'], ['N', '22:00-06:00']]);
});
it('a legend with the face of a clock means the three shifts', () => {
  expect(read(`${PLAN}\nF = 6-2, S = 2-10, N = 10-6`).codes.map((c) => c[1])).toEqual(Object.values(KNOWN));
  expect(read(PLAN, { given: { F: '6-2', S: '2-10', N: '10-6' } }).codes.map((c) => c[1])).toEqual(Object.values(KNOWN));
});
it('a cross or a day off with a meaning is not asked for', () => {
  expect(read(`${PLAN.replace('frei', 'ZA').replace(';U;', ';X;')}\nZA = Zeitausgleich, X = frei`, { saved: KNOWN })).toMatchObject({ ask: false });
  const crosses = 'Name;Mo;Di;Mi;Do\nAli;x;x;;x\nEva;x;U;x;x\nx = Dienst, U = Urlaub';
  expect(read(crosses).ask).toBe(false);
});
it('"F" is free next to any way to write hours', () => {
  for (const day of ['0800-1600', '8,5', '8 Std', '8.5 h']) {
    const text = `Name;Mo;Di;Mi;Do;Fr\nAli;${day};${day};F;${day};${day}`;
    expect(read(text, { saved: KNOWN, templates: [{ name: 'Frühdienst', times: '06:00-14:00' }] })).toEqual({ text, codes: [], ask: false });
  }
});
it('a letter for days off that is a duty here is one', () => {
  expect(read(PLAN.replace('frei', 'K'), { saved: { ...KNOWN, K: '10:00-18:00' } }).codes).toContainEqual(['K', '10:00-18:00']);
  expect(read(PLAN.replace('frei', 'K'), { saved: { ...KNOWN, K: 'frei' } }).codes).toHaveLength(3);
});
