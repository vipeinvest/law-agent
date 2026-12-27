import { beforeEach, describe, expect, it, vi } from 'vitest';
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
/** answer of GET /api/timer */
let reading: () => Answer;
let clockNow: number;
let n: number;

function open(): Queue {
  return createQueue({
    storage: { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => void store.set(k, v), removeItem: (k) => void store.delete(k) },
    online: () => online,
    newId: () => `id-${++n}`,
    now: () => clockNow,
    fetch: async (_url, init) => {
      if (init.method === 'GET') {
        const r = reading();
        if (r === 'offline') throw new TypeError('Failed to fetch');
        return { ok: r.status < 300, status: r.status, json: async () => r.body ?? {} };
      }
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
  reading = () => ({ status: 503 });
  clockNow = Date.parse(T(20));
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
  it('without the change of project the clock before runs on, and its stop counts for it', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    await q.act(ANNA, { action: 'switch', at: T(9), startedAt: T(8), projectId: 'gone' });
    await q.act(ANNA, { action: 'break_start', at: T(10), startedAt: T(9) });
    await q.act(ANNA, { action: 'stop', at: T(12), startedAt: T(9) });
    online = true;
    answer = (b) => (b.action === 'switch' ? { status: 400, body: { error: 'Projekt nicht gefunden.' } } : { status: 200, body: state(b.action !== 'stop') });
    expect(await q.flush(ANNA)).toMatchObject({ reason: null });
    expect(sent.map((b) => [b.action, b.startedAt])).toEqual([['start', undefined], ['switch', T(8)], ['break_start', T(8)], ['stop', T(8)]]);
    expect(q.failed(ANNA).map((f) => f.items.map((i) => i.body.action))).toEqual([['switch']]);
  });
  it.each([200, 403, 404])('waits when a proxy answers %i in place of the app', async (status) => {
    const q = open();
    answer = () => ({ status });
    expect(await q.act(ANNA, { action: 'start', at: T(8) })).toEqual({ status: 'waiting', reason: 'server' });
    answer = (b) => ({ status: 200, body: state(b.action !== 'stop') });
    expect((await q.flush(ANNA)).sent).toBe(1);
    expect(q.pending(ANNA)).toEqual([]);
  });
  it('an action that a firewall never lets through does not hold up the others for ever', async () => {
    const q = open();
    answer = (b) => (b.note === '<script>' ? { status: 403 } : { status: 200, body: state(true) });
    await q.act(ANNA, { action: 'start', at: T(8), note: '<script>' });
    for (let i = 0; i < 6; i++) {
      clockNow += 10 * 60_000;
      await q.flush(ANNA);
    }
    expect(q.pending(ANNA)).toHaveLength(1); // the app does not answer either
    reading = () => ({ status: 200, body: { ...state(false), userId: ANNA } });
    await q.flush(ANNA);
    expect(q.pending(ANNA)).toEqual([]);
    expect(q.failed(ANNA)).toHaveLength(1);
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
  it('an outage of the server keeps everything, however often it is tried', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    online = true;
    answer = () => ({ status: 500, body: { error: 'Interner Fehler.' } });
    // many attempts within a few minutes
    for (let i = 0; i < 20; i++) expect((await q.flush(ANNA)).reason).toBe('server');
    // an outage of hours: reading the clock fails as well
    clockNow += 5 * 3600_000;
    reading = () => ({ status: 500 });
    for (let i = 0; i < 20; i++) expect((await q.flush(ANNA)).reason).toBe('server');
    expect(actions(q)).toEqual(['start']);
    expect(q.failed(ANNA)).toEqual([]);
    answer = () => ({ status: 200, body: state(true) });
    expect(await q.flush(ANNA)).toMatchObject({ sent: 1, reason: null });
    expect(sent.at(-1)).toMatchObject({ action: 'start', at: T(8), clientId: 'id-1' });
  });
  it('an action the server cannot process does not block the others for ever', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    online = true;
    answer = () => ({ status: 500, body: { error: 'Interner Fehler.' } });
    reading = () => ({ status: 200, body: state(false) }); // everything else works
    for (let i = 0; i < 10; i++) expect((await q.flush(ANNA)).reason).toBe('server');
    expect(actions(q)).toEqual(['start']);
    clockNow += 31 * 60_000;
    await q.flush(ANNA);
    expect(actions(q)).toEqual([]);
    expect(q.failed(ANNA)).toHaveLength(1);
    expect(q.failed(ANNA)[0].items).toEqual([{ id: 'id-1', userId: ANNA, body: { action: 'start', at: T(8) } }]);
  });
  it('a refusal is listed when nobody is looking at the button any more', async () => {
    const q = open();
    let watching = true;
    answer = async () => {
      watching = false; // moved to another page before the answer arrived
      return { status: 409, body: { error: 'Es läuft bereits eine Zeiterfassung.' } };
    };
    expect(await q.act(ANNA, { action: 'start', at: T(8) }, () => watching)).toEqual({ status: 'refused', message: 'Es läuft bereits eine Zeiterfassung.' });
    expect(q.pending(ANNA)).toEqual([]);
    expect(open().failed(ANNA).map((f) => [f.message, f.items.map((i) => i.body.action)])).toEqual([['Es läuft bereits eine Zeiterfassung.', ['start']]]);
  });
  it('a refusal shown only for a moment can be put on the list afterwards', async () => {
    answer = () => ({ status: 409, body: { error: 'Nein.' } });
    const q = open();
    await q.act(ANNA, { action: 'stop', at: T(8) });
    clockNow += 60_000; // long enough to read this one
    await q.act(ANNA, { action: 'stop', at: T(9) });
    expect(q.failed(ANNA)).toEqual([]);
    clockNow += 1000;
    q.leaveButton(BERTA);
    q.leaveButton(ANNA);
    q.leaveButton(ANNA);
    expect(q.failed(ANNA)).toEqual([{ id: 'id-2', userId: ANNA, message: 'Nein.', items: [{ id: 'id-2', userId: ANNA, body: { action: 'stop', at: T(9) } }] }]);
  });
  it('after a refusal the device asks for the state of the clock', async () => {
    const q = open();
    q.noteServer(ANNA, state(true, T(10)) as never);
    answer = () => ({ status: 409, body: { error: 'Keine laufende Zeiterfassung.' } });
    reading = () => ({ status: 200, body: { ...state(false, T(11)), userId: ANNA } });
    expect((await q.act(ANNA, { action: 'stop', at: T(10) })).status).toBe('refused');
    await vi.waitFor(() => expect(q.clock(ANNA)).toEqual(state(false, T(11))));
    // the answer for another login is not hers
    reading = () => ({ status: 200, body: { ...state(true, T(12)), userId: BERTA } });
    await q.act(ANNA, { action: 'stop', at: T(10) });
    await new Promise((r) => setTimeout(r, 5));
    expect(q.clock(ANNA)?.running).toBe(false);
  });
  it('waiting actions follow the start time the server has booked (phone clock runs ahead)', async () => {
    online = false;
    const q = open();
    const booked = new Date(Date.parse(T(8)) - 40_000).toISOString();
    await q.act(ANNA, { action: 'start', at: T(8) });
    await q.act(ANNA, { action: 'break_start', at: T(9), startedAt: T(8) });
    await q.act(ANNA, { action: 'stop', at: T(10), startedAt: T(8) });
    await q.act(ANNA, { action: 'start', at: T(12) });
    await q.act(ANNA, { action: 'stop', at: T(14), startedAt: T(12) });
    online = true;
    answer = (b) => ({ status: 200, body: b.action === 'stop' ? state(false) : { ...state(true), startedAt: b.at === T(8) || b.startedAt === booked ? booked : b.at } });
    await q.flush(ANNA);
    expect(sent.map((b) => [b.action, b.startedAt])).toEqual([['start', undefined], ['break_start', booked], ['stop', booked], ['start', undefined], ['stop', T(12)]]);
  });
  it('a repeated start does not hand its shift over to a clock started later elsewhere', async () => {
    online = false;
    const q = open();
    await q.act(ANNA, { action: 'start', at: T(8) });
    await q.act(ANNA, { action: 'stop', at: T(10), startedAt: T(8) });
    online = true;
    answer = (b) => ({ status: 200, body: b.action === 'start' ? { ...state(true), startedAt: T(9), repeated: true } : state(false) });
    await q.flush(ANNA);
    expect(sent.map((b) => b.startedAt)).toEqual([undefined, T(8)]);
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
    const full = createQueue({ storage: { getItem: () => null, setItem: () => { throw new Error('quota'); }, removeItem: () => undefined }, online: () => false, newId: () => 'x', now: () => 0, fetch: async () => { throw new Error('no'); } });
    await full.act(ANNA, { action: 'start', at: T(8) });
    expect(full.pending(ANNA)).toHaveLength(1);
  });
});
