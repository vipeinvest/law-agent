import { describe, expect, it } from 'vitest';
import { whoIs } from '@/domain/person-keys';

const users = [
  { id: 'vera', name: 'Vera Mehl', email: 'vera@brot.at', personnelNo: '7' },
  { id: 'paul', name: 'Paul Klein', email: null, personnelNo: null },
  { id: 'paul2', name: 'Paul Groß', email: null, personnelNo: null },
  { id: 'anna', name: 'Anna Maria Huber', email: null, personnelNo: null },
  { id: 'j1', name: 'Jan Berg', email: null, personnelNo: '1' },
  { id: 'j2', name: 'Jan Berg', email: null, personnelNo: '2' },
];

describe('who a name in a list is', () => {
  it.each(['Vera Mehl', 'vera  mehl', 'Mehl Vera', 'Mehl, Vera', 'VERA@brot.at', '7'])('knows %s', (name) => expect(whoIs(name, users)).toEqual({ sure: 'vera', likely: null }));
  it.each([
    ['Vera', 'vera'],
    ['V. Mehl', 'vera'],
    ['Mag. Vera Mehl', 'vera'],
    ['Fr. Mehl', 'vera'],
    ['Anna Huber', 'anna'],
    ['Huber', 'anna'],
  ])('takes %s for a likely one', (name, id) => expect(whoIs(name, users)).toEqual({ sure: null, likely: id }));
  it.each(['Paul', 'M.', 'Di Mehl', 'Ma Mehl', 'Jan Berg', 'Mehlmann', 'Frau', '', 'Vera Klein', 'Xaver'])('does not guess with %s', (name) => expect(whoIs(name, users)).toEqual({ sure: null, likely: null }));
});
