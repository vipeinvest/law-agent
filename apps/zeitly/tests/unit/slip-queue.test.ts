import { beforeEach, expect, it, vi } from 'vitest';
import { dropSlip, keepSlip, sendSlips, waitingSlips } from '@/lib/slip-queue';
import type { SlipInput } from '@/domain/work-slip';

/** In a cellar there is no connection: a signed slip waits on the phone. */
const store = new Map<string, string>();
let full = false;
const answers: Array<(() => Response) | 'offline'> = [];
const sent: string[] = [];
const slip = (request: string) => ({ request, date: '2026-12-01', projectId: null, customer: 'Berger', done: 'x', material: [], lines: [], signature: null }) as SlipInput;
const json = (status: number, body: object) => () => new Response(JSON.stringify(body), { status });
const ok = (no: number) => json(201, { slip: { id: `id-${no}`, no } });

beforeEach(() => {
  store.clear();
  full = false;
  answers.length = sent.length = 0;
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      store.set(k, v);
    },
  });
  vi.stubGlobal('fetch', async (_: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)).request);
    const a = answers.shift()!;
    if (a === 'offline') throw new TypeError('Failed to fetch');
    return a();
  });
});

it('waits without a connection and goes out later, once', async () => {
  expect(keepSlip('andi', slip('a'))).toBe(true);
  answers.push('offline');
  expect(await sendSlips('andi')).toEqual([]);
  expect(waitingSlips('andi')).toHaveLength(1);
  answers.push(ok(7));
  expect(await sendSlips('andi')).toEqual([{ request: 'a', id: 'id-7', no: 7 }]);
  expect([waitingSlips('andi'), await sendSlips('andi'), sent]).toEqual([[], [], ['a', 'a']]);
});

it('belongs to whoever wrote it', async () => {
  keepSlip('andi', slip('a'));
  expect(await sendSlips('dejan')).toEqual([]);
  expect([sent, waitingSlips('dejan'), waitingSlips('andi').length]).toEqual([[], [], 1]);
});

it('one that is refused says why and does not hold up the next; a server that is away changes nothing', async () => {
  for (const r of ['a', 'b', 'c']) keepSlip('andi', slip(r));
  answers.push(json(400, { error: 'Der Tag liegt in der Zukunft.' }), ok(8), json(503, {}));
  expect((await sendSlips('andi')).map((x) => x.no)).toEqual([8]);
  expect(waitingSlips('andi').map((w) => [w.slip.request, w.error])).toEqual([['a', 'Der Tag liegt in der Zukunft.'], ['c', undefined]]);
  // signed out: it waits for the next login
  answers.push(json(401, { error: 'Nicht angemeldet.' }), json(401, {}));
  await sendSlips('andi');
  expect(waitingSlips('andi')[1].error).toBeUndefined();
  dropSlip('a');
  expect(waitingSlips('andi').map((w) => w.slip.request)).toEqual(['c']);
});

it('says when the phone cannot keep it', () => {
  full = true;
  expect(keepSlip('andi', slip('a'))).toBe(false);
});
