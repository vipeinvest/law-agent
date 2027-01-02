import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { nextHeadersMock, createBench, type Bench } from '../helpers/app';

vi.mock('next/headers', () => nextHeadersMock());

import { listDepartments } from '@/lib/departments';
import { listQualifications } from '@/lib/qualifications';
import { listUsers, visibleUsers } from '@/lib/repo';

/** Databases without a German collation, such as the small Postgres image, put Ö, Č and small letters after Z. */
let b: Bench;
const SORTED = ['Anna Auer', 'Čedo Marić', 'Dora Huber', 'eva klein', 'Ömer Cetin', 'Rudi Lang', 'Zeynep Ay'];
let lead: string;

beforeAll(async () => {
  b = await createBench();
  lead = await b.addUser('manager', 'Dora Huber');
  for (const name of [...SORTED].reverse()) if (name !== 'Dora Huber') await b.addUser('employee', name, {}, lead);
  for (const name of ['Zentrale', 'Österreich', 'Büro 10', 'Büro 2']) await b.db.query(`insert into zt_departments (org_id, name) values ($1,$2)`, [b.orgId, name]);
  for (const name of ['Zange', 'Ölbrenner', 'Erste Hilfe']) await b.db.query(`insert into zt_qualifications (org_id, name) values ($1,$2)`, [b.orgId, name]);
});
afterAll(() => b.close());

it('people, departments and qualifications stand where one looks for them', async () => {
  const names = (list: Array<{ name: string }>) => list.map((x) => x.name);
  expect(names(await listUsers(b.db, b.orgId)).filter((n) => SORTED.includes(n))).toEqual(SORTED);
  expect(names(await visibleUsers(b.db, await b.user(lead)))).toEqual(SORTED);
  expect(names(await listDepartments(b.db, b.orgId))).toEqual(['Büro 2', 'Büro 10', 'Österreich', 'Zentrale']);
  expect(names(await listQualifications(b.db, b.orgId))).toEqual(['Erste Hilfe', 'Ölbrenner', 'Zange']);
});
