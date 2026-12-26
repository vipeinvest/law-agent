import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDb } from '@/db/client';
import { ApiError, handler } from '@/lib/api';

const answer = async (fail: () => unknown) => {
  const res = await handler(async () => {
    throw await fail();
  })(new Request('http://localhost/api/timer'), { params: {} });
  return { status: res.status, body: await res.json() };
};
const pgError = (code: string) => Object.assign(new Error('from the server'), { code });

beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => undefined));
afterEach(() => vi.restoreAllMocks());

describe('unexpected errors of the API', () => {
  it('answers 503 while the database cannot be reached', async () => {
    const db = await createDb({ kind: 'pg', url: 'postgres://nobody@127.0.0.1:1/nothing' });
    const res = await answer(() => db.query('select 1').catch((e) => e));
    await db.close();
    expect(res.status).toBe(503);
    expect(res.body.error).toContain('nicht erreichbar');
  });
  it.each([
    ['the server shuts down', pgError('57P01')],
    ['the server is starting', pgError('57P03')],
    ['too many connections', pgError('53300')],
    ['connection failure', pgError('08006')],
    ['connection reset', pgError('ECONNRESET')],
    ['connection closed by pg', new Error('Connection terminated unexpectedly')],
    ['pool waits too long', new Error('timeout exceeded when trying to connect')],
    ['all addresses refused', new AggregateError([pgError('ECONNREFUSED')], '')],
  ])('503: %s', async (_name, e) => {
    expect((await answer(() => e)).status).toBe(503);
  });
  it('answers 500 for a fault of the request itself', async () => {
    for (const e of [pgError('23505'), pgError('42601'), new Error('x is not a function'), 'text', null]) expect((await answer(() => e)).status).toBe(500);
  });
  it('keeps the status of an expected refusal', async () => {
    expect(await answer(() => new ApiError(409, 'Nein.'))).toEqual({ status: 409, body: { error: 'Nein.' } });
  });
});
