import { beforeEach, describe, expect, it } from 'vitest';
import { createQueue, type Queue } from '@/lib/offline-queue';

const ANNA = 'anna';
const BERTA = 'berta';
const T = (h: number) => new Date(Date.UTC(2026, 11, 1, h)).toISOString();
const state = (running: boolean, asOf = T(20)) => ({ running, startedAt: running ? T(8) : null, onBreak: false, breakStartedAt: null, breakMinutes: 0, type: 'work', location: 'office', projectId: null, note: null, elapsedMinutes: 0, asOf });

type Answer = { status: number; body?: unknown } | 'offline';
let store: Map<string, string>;
let online: boolean;
let sent: Array<Record<string, unknown>>;
let answer: (body: Record<string, unknown>) => Answer | Promise<Answer>;
let n: number;

function open(): Queue {
  return createQueue({
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    online: () => online,
    newId: () => `id-${++n}`,
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init.body));
      sent.push(body);
      const a = await answer(body);
      if (a === 'offline') throw new TypeError('Failed to fetch');
      return { ok: a.status < 300, status: a.status, json: async () => a.body ?? {} };
    },
  });
}
const actions = (q: Queue, user = ANNA) => q.pending(user).map((i) => i.body.action);

beforeEach(() => {
  store = new Map();
  online = true;
  sent = [];
  n = 0;
  answer = (b) => ({ status: 200, body: state(b.action !== 'stop') });
});

describe('offline queue', () => {
  it('sends at once when online, with the ids of person and action', async () => {
    const q = open();
    expect(await q.act(ANNA, { action: 'start', at: T(8) })).toMatchObject({ status: 'sent' });
    expect(sent).toEqual([{ action: 'start', at: T(8), userId: ANNA, clientId: 'id-1' }]);
    expect(q.pending(ANNA)).toEqual([]);
    expect(q.clock(ANNA)?.running).toBe(true);
  });
  it('keeps actions while offline, survives a restart and sends them in order', async () => {
    online = false;
    const q = open();
    expect(await q.act(ANNA, { action: 'start', at: T(8) })).toEqual({ status: 'waiting', reason: 'offline' });
    await q.act(ANNA, { action: 'stop', at: T(16) });
    expect(sent).toEqual([]);
    online = true;
    const later = open();
    expect(actions(later)).toEqual(['start', 'stop']);
    expect(await later.flush(ANNA)).toMatchObject({ sent: 2, reason: null });
    expect(sent.map((b) => [b.action, b.clientId])).toEqual([['start', 'id-1'], ['stop', 'id-2']]);
    expect(later.pending(ANNA)).toEqual([]);
  });
  it('a lost answer leads to a repeat with the same id', async () => {
    answer = () => 'offline';
    const q = open();
    expect((await q.act(ANNA, { action: 'start', at: T(8) })).status).toBe('waiting');
    answer = () => ({ status: 200, body: state(true) });
    await q.flush(ANNA);
    expect(sent.map((b) => b.clientId)).toEqual(['id-1', 'id-1']);
    expect(q.pending(ANNA)).toEqual([]);
  });
  it.each([
    [401, 'login'],
    [408, 'server'],
    [429, 'server'],
    [502, 'server'],
    [503, 'server'],
  ])('keeps everything on %d', async (status, reason) => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    await q.act(ANNA, { action: 'stop', at: T(16) });
    online = true;
    answer = () => ({ status });
    for (let i = 0; i < 8; i++) expect(await q.flush(ANNA)).toMatchObject({ sent: 0, reason });
    expect(actions(q)).toEqual(['start', 'stop']);
    expect(q.failed(ANNA)).toEqual([]);
    expect(q.waiting()).toBe(2);
  });
  it('never sends the actions of another person', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    online = true;
    await q.flush(BERTA);
    await q.act(BERTA, { action: 'start', at: T(9) });
    expect(sent.map((b) => b.userId)).toEqual([BERTA]);
    expect(actions(q)).toEqual(['start']);
    expect(q.clock(ANNA)).toBeNull();
    // a page of Anna that is still open while Berta is logged in
    answer = () => ({ status: 403, body: { error: 'x', details: { code: 'other_user' } } });
    expect(await q.flush(ANNA)).toMatchObject({ sent: 0, reason: 'other_user' });
    expect(actions(q)).toEqual(['start']);
  });
  it('a refused start is listed together with the rest of its shift; the next shift is still sent', async () => {
    online = false;
    const q = open();
    for (const [action, h] of [['start', 6], ['break_start', 8], ['break_end', 9], ['stop', 10], ['start', 12], ['stop', 14]] as const) await q.act(ANNA, { action, at: T(h) });
    online = true;
    answer = (b) => (b.at === T(6) ? { status: 409, body: { error: 'Es läuft bereits eine Zeiterfassung.' } } : { status: 200, body: state(b.action !== 'stop') });
    expect(await q.flush(ANNA)).toMatchObject({ sent: 2, reason: null });
    expect(sent.map((b) => b.at)).toEqual([T(6), T(12), T(14)]);
    const [shift, ...rest] = q.failed(ANNA);
    expect(rest).toEqual([]);
    expect(shift.message).toBe('Es läuft bereits eine Zeiterfassung.');
    expect(shift.items.map((i) => i.body.action)).toEqual(['start', 'break_start', 'break_end', 'stop']);
    expect(q.failed(BERTA)).toEqual([]);
    // send again
    answer = (b) => ({ status: 200, body: state(b.action !== 'stop') });
    sent = [];
    await q.retry(ANNA, shift.id);
    expect(sent.map((b) => b.clientId)).toEqual(['id-1', 'id-2', 'id-3', 'id-4']);
    expect(q.failed(ANNA)).toEqual([]);
  });
  it('refused actions stay listed until they are discarded', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'stop', at: T(8) });
    online = true;
    answer = () => ({ status: 409, body: { error: 'Keine laufende Zeiterfassung.' } });
    await q.flush(ANNA);
    expect(open().failed(ANNA)).toHaveLength(1);
    q.discard(ANNA, q.failed(ANNA)[0].id);
    expect(open().failed(ANNA)).toEqual([]);
  });
  it('a refusal right after the tap is reported to the caller and not listed as well', async () => {
    answer = () => ({ status: 409, body: { error: 'Es läuft bereits eine Zeiterfassung.' } });
    const q = open();
    expect(await q.act(ANNA, { action: 'start', at: T(8) })).toEqual({ status: 'refused', message: 'Es läuft bereits eine Zeiterfassung.' });
    expect(q.pending(ANNA)).toEqual([]);
    expect(q.failed(ANNA)).toEqual([]);
  });
  it('an action the server cannot process does not block the others for ever', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    online = true;
    answer = () => ({ status: 500, body: { error: 'Interner Fehler.' } });
    for (let i = 0; i < 4; i++) expect((await q.flush(ANNA)).reason).toBe('server');
    expect(actions(q)).toEqual(['start']);
    await q.flush(ANNA);
    expect(actions(q)).toEqual([]);
    expect(q.failed(ANNA)).toHaveLength(1);
  });
  it('parallel calls send every action once', async () => {
    const q = open();
    answer = async (b) => {
      await new Promise((r) => setTimeout(r, 5));
      return { status: 200, body: state(b.action !== 'stop') };
    };
    const res = await Promise.all([q.act(ANNA, { action: 'start', at: T(8) }), q.flush(ANNA), q.act(ANNA, { action: 'update', note: 'x' }), q.flush(ANNA)]);
    expect(sent.map((b) => b.action)).toEqual(['start', 'update']);
    expect(res[0]).toMatchObject({ status: 'sent' });
    expect(res[2]).toMatchObject({ status: 'sent' });
  });
  it('keeps the newest server state per person', () => {
    const q = open();
    q.noteServer(ANNA, state(true, T(10)) as never);
    q.noteServer(ANNA, state(false, T(9)) as never); // an older page from the cache
    expect(q.clock(ANNA)?.running).toBe(true);
    q.noteServer(ANNA, state(false, T(11)) as never);
    expect(open().clock(ANNA)?.running).toBe(false);
  });
  it('actions stored by an earlier app version are listed for a decision, not sent on their own', async () => {
    store.set('zt:queue:v1', JSON.stringify([{ url: '/api/timer', body: { action: 'start', at: T(8) }, ts: 1 }, { url: '/api/timer', body: { action: 'stop', at: T(9) }, ts: 2 }]));
    const q = open();
    await q.flush(ANNA);
    expect(sent).toEqual([]);
    expect(q.failed(ANNA)[0].items).toHaveLength(2);
    expect(store.has('zt:queue:v1')).toBe(false);
    await q.retry(ANNA, q.failed(ANNA)[0].id);
    expect(sent.map((b) => [b.action, b.userId])).toEqual([['start', ANNA], ['stop', ANNA]]);
  });
  it('works without storage and with damaged content', async () => {
    store.set('zt:queue:v2', '{broken');
    const q = open();
    expect((await q.act(ANNA, { action: 'start', at: T(8) })).status).toBe('sent');
    online = false;
    const full = createQueue({ storage: { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined }, online: () => false, newId: () => 'x', fetch: async () => { throw new Error('no'); } });
    await full.act(ANNA, { action: 'start', at: T(8) });
    expect(full.pending(ANNA)).toHaveLength(1);
  });
});
