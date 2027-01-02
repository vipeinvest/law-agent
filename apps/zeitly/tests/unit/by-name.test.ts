import { expect, it } from 'vitest';
import { byName } from '@/domain/by-name';

const sorted = (names: string[]) => names.map((name) => ({ name })).sort(byName).map((x) => x.name);
it('titles do not decide where somebody stands in a list', () => {
  expect(sorted(['Mag.pharm. Gerda Huber', 'Clara Dorn', 'DI Jakob Steiner', 'Mag.pharm. Anna Berger', 'Anna Berger', 'Öslem Ay'])).toEqual(['Anna Berger', 'Mag.pharm. Anna Berger', 'Clara Dorn', 'Mag.pharm. Gerda Huber', 'DI Jakob Steiner', 'Öslem Ay']);
  expect(sorted(['Büro 10', 'Dr. Huber', 'Büro 2'])).toEqual(['Büro 2', 'Büro 10', 'Dr. Huber']);
});
