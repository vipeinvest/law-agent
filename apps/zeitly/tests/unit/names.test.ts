import { expect, it } from 'vitest';
import { callName, splitTitle } from '@/domain/names';

it('people are called by their first name and not by their title', () => {
  for (const [name, first] of [['Ing. Lukas Brandl', 'Lukas'], ['DI Jakob Steiner', 'Jakob'], ['Dipl.-Ing. Dr. Eva Maria Kurz', 'Eva'], ['Mag.a Anna Huber', 'Anna'], ['Mag.pharm. Anna Berger', 'Anna'], ['Dr. med. vet. Jo Lang', 'Jo'], ['DI(FH) Max Berg, MSc', 'Max'], ['Univ.-Prof. Dr. Ida Lenz', 'Ida'], ['Frau Gerda Wolf', 'Gerda'], ['Anna Huber', 'Anna'], ['Di Lorenzo', 'Di'], ['Ma Long', 'Ma'], ['Dr. Huber', 'Dr. Huber'], ['Mag Huber', 'Mag'], ['Emir', 'Emir'], [' Lea  Sommer ', 'Lea'], ['', '']])
    expect(callName(name), name).toBe(first);
});
it('a title is kept apart from the name', () => {
  expect(splitTitle('Dipl.-Ing. Dr. Eva Maria Kurz')).toEqual({ title: 'Dipl.-Ing. Dr.', name: 'Eva Maria Kurz' });
  expect(splitTitle('Anna Huber')).toEqual({ title: '', name: 'Anna Huber' });
  expect(splitTitle('Di Lorenzo Maria')).toEqual({ title: '', name: 'Di Lorenzo Maria' });
});
