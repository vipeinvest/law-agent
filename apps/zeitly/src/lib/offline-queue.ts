/**
 * Queue for timer actions on the device.
 * Every action is stored first and sent afterwards. It carries the person who tapped and an id of its own, so a
 * repeat is harmless and nobody else's login can send it. It leaves the queue only when the server has booked it;
 * a refused action moves to a list where the person decides (send again or discard).
 */
import type { ServerClock, TimerAction } from './clock';

const KEY = 'zt:queue:v2';
const OLD_KEY = 'zt:queue:v1';
const URL_TIMER = '/api/timer';
/** After this many internal server errors for the same action the person decides. */
const MAX_SERVER_ERRORS = 5;

export interface QueueItem {
  /** client id – the server counts it once */
  id: string;
  userId: string;
  body: TimerAction;
  errors?: number;
}
/** A refused action. A refused start keeps the rest of its shift with it. */
export interface FailedShift {
  id: string;
  userId: string;
  message: string;
  items: QueueItem[];
}
export type WaitReason = 'offline' | 'server' | 'login' | 'other_user';
export type ActResult = { status: 'sent' } | { status: 'waiting'; reason: WaitReason } | { status: 'refused'; message: string };

interface Stored {
  pending: QueueItem[];
  failed: FailedShift[];
  clock: { userId: string; state: ServerClock } | null;
}
export interface QueueSnapshot extends Stored {
  /** why the last transfer stopped; null while nothing is wrong */
  reason: WaitReason | null;
}

interface Env {
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  online: () => boolean;
  newId: () => string;
  fetch: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
}

const EMPTY: Stored = { pending: [], failed: [], clock: null };
export const EMPTY_SNAPSHOT: QueueSnapshot = { ...EMPTY, reason: null };

export function createQueue(env: Env) {
  const listeners = new Set<() => void>();
  let memory: string | null = null; // only used when the browser refuses to store
  let reason: WaitReason | null = null;
  let cached: { raw: string | null; reason: WaitReason | null; snap: QueueSnapshot } | null = null;
  let running: Promise<FlushResult> | null = null;
  /** actions whose caller is still waiting for the answer, with the refusal once it is known */
  const direct = new Map<string, string | null>();

  function snapshot(): QueueSnapshot {
    let raw = memory;
    if (raw === null) {
      try {
        raw = env.storage.getItem(KEY);
      } catch {
        raw = null;
      }
    }
    if (cached && cached.raw === raw && cached.reason === reason) return cached.snap;
    let data = EMPTY;
    try {
      if (raw) data = { ...EMPTY, ...(JSON.parse(raw) as Stored) };
    } catch {
      /* damaged content counts as empty */
    }
    cached = { raw, reason, snap: { ...data, reason } };
    return cached.snap;
  }
  function notify() {
    listeners.forEach((l) => l());
  }
  function save(patch: Partial<Stored>) {
    const { pending, failed, clock } = { ...snapshot(), ...patch };
    const raw = JSON.stringify({ pending, failed, clock });
    try {
      env.storage.setItem(KEY, raw);
      memory = null;
    } catch {
      memory = raw;
    }
    notify();
  }
  function setReason(r: WaitReason | null) {
    if (r === reason) return;
    reason = r;
    notify();
  }

  const pending = (userId: string) => snapshot().pending.filter((i) => i.userId === userId);
  const failed = (userId: string) => snapshot().failed.filter((f) => f.userId === userId);

  /** Last server state of this person's clock, or null when the device does not know it. */
  function clock(userId: string): ServerClock | null {
    const c = snapshot().clock;
    return c && c.userId === userId ? c.state : null;
  }
  function newest(userId: string, state: ServerClock): Stored['clock'] {
    const known = clock(userId);
    return known && known.asOf > state.asOf ? { userId, state: known } : { userId, state };
  }
  function noteServer(userId: string, state: ServerClock) {
    if (clock(userId)?.asOf !== state.asOf) save({ clock: newest(userId, state) });
  }

  /** Moves a refused action out of the queue; after a refused start the rest of that shift cannot be booked either. */
  function refuse(item: QueueItem, message: string) {
    const { pending: all, failed: list } = snapshot();
    if (!all.some((i) => i.id === item.id)) return; // another tab was faster
    const own = all.filter((i) => i.userId === item.userId);
    const items = [item];
    if (item.body.action === 'start') for (const i of own.slice(own.findIndex((x) => x.id === item.id) + 1)) {
      if (i.body.action === 'start') break;
      items.push(i);
    }
    const ids = new Set(items.map((i) => i.id));
    const keep = all.filter((i) => !ids.has(i.id));
    if (items.length === 1 && direct.has(item.id)) {
      direct.set(item.id, message); // the person is looking at the button right now and sees the message there
      return save({ pending: keep });
    }
    save({ pending: keep, failed: [...list.filter((f) => f.id !== item.id), { id: item.id, userId: item.userId, message, items: items.map(({ errors: _e, ...i }) => i) }] });
  }

  async function send(item: QueueItem): Promise<WaitReason | null> {
    if (!env.online()) return 'offline';
    let res: { ok: boolean; status: number; json: () => Promise<unknown> };
    let data: { error?: string; details?: { code?: string } } & Partial<ServerClock>;
    try {
      res = await env.fetch(URL_TIMER, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...item.body, userId: item.userId, clientId: item.id }) });
      data = ((await res.json().catch(() => null)) ?? {}) as typeof data;
    } catch {
      return 'offline';
    }
    if (res.ok) {
      save({ pending: snapshot().pending.filter((i) => i.id !== item.id), ...(data.asOf ? { clock: newest(item.userId, data as ServerClock) } : {}) });
      return null;
    }
    if (res.status === 401) return 'login';
    if (res.status === 403 && data.details?.code === 'other_user') return 'other_user';
    if (res.status === 500) {
      const errors = (item.errors ?? 0) + 1;
      if (errors < MAX_SERVER_ERRORS) {
        save({ pending: snapshot().pending.map((i) => (i.id === item.id ? { ...i, errors } : i)) });
        return 'server';
      }
      refuse(item, 'Der Server konnte diese Stempelung nicht verarbeiten.');
      return null;
    }
    if (res.status > 500 || res.status === 408 || res.status === 425 || res.status === 429) return 'server';
    refuse(item, data.error || 'Vom Server abgelehnt.');
    return null;
  }

  interface FlushResult {
    sent: number;
    reason: WaitReason | null;
  }
  async function run(userId: string): Promise<FlushResult> {
    adoptOldQueue(userId);
    let sent = 0;
    for (;;) {
      const item = pending(userId)[0];
      if (!item) break;
      const stop = await send(item);
      if (stop) {
        setReason(stop);
        return { sent, reason: stop };
      }
      if (!failed(userId).some((f) => f.id === item.id) && !direct.get(item.id)) sent++;
    }
    setReason(null);
    return { sent, reason: null };
  }
  /** Sends what waits for this person, in order. Calls at the same time share one run. */
  async function flush(userId: string): Promise<FlushResult> {
    while (running) await running;
    if (!pending(userId).length && !oldQueue()) {
      setReason(null);
      return { sent: 0, reason: null };
    }
    running = run(userId).finally(() => {
      running = null;
    });
    return running;
  }

  async function act(userId: string, body: TimerAction): Promise<ActResult> {
    const item: QueueItem = { id: env.newId(), userId, body };
    direct.set(item.id, null);
    save({ pending: [...snapshot().pending, item] });
    const res = await flush(userId);
    const message = direct.get(item.id);
    direct.delete(item.id);
    if (message) return { status: 'refused', message };
    const listed = failed(userId).find((f) => f.items.some((i) => i.id === item.id));
    if (listed) return { status: 'refused', message: listed.message };
    return pending(userId).some((i) => i.id === item.id) ? { status: 'waiting', reason: res.reason ?? 'server' } : { status: 'sent' };
  }

  async function retry(userId: string, id: string): Promise<FlushResult> {
    const s = snapshot();
    const shift = s.failed.find((f) => f.id === id && f.userId === userId);
    if (shift) save({ failed: s.failed.filter((f) => f !== shift), pending: [...shift.items, ...s.pending] });
    return flush(userId);
  }
  function discard(userId: string, id: string) {
    save({ failed: snapshot().failed.filter((f) => !(f.id === id && f.userId === userId)) });
  }

  function oldQueue(): string | null {
    try {
      return env.storage.getItem(OLD_KEY);
    } catch {
      return null;
    }
  }
  /** Entries of the first queue format do not say whose they are, so the person decides. */
  function adoptOldQueue(userId: string) {
    const raw = oldQueue();
    if (!raw) return;
    let bodies: TimerAction[] = [];
    try {
      bodies = (JSON.parse(raw) as Array<{ body: TimerAction }>).map((x) => x.body).filter((b) => b?.action);
    } catch {
      /* damaged content: nothing to keep */
    }
    if (bodies.length) {
      const items = bodies.map((body) => ({ id: env.newId(), userId, body }));
      save({ failed: [...snapshot().failed, { id: items[0].id, userId, message: 'Auf diesem Gerät war noch eine ältere Stempelung gespeichert. Bitte nur senden, wenn sie von dir ist.', items }] });
    }
    env.storage.removeItem(OLD_KEY);
  }

  return {
    act,
    flush,
    retry,
    discard,
    pending,
    failed,
    clock,
    noteServer,
    snapshot,
    /** waiting actions of everybody on this device (login page) */
    waiting: () => snapshot().pending.length,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    /** another tab has changed the storage */
    changed: notify,
  };
}
export type Queue = ReturnType<typeof createQueue>;

function newId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

let browserQueue: Queue | null = null;
/** The queue of this browser. Only call it on the client. */
export function deviceQueue(): Queue {
  if (!browserQueue) {
    const q = createQueue({
      storage: { getItem: (k) => window.localStorage.getItem(k), setItem: (k, v) => window.localStorage.setItem(k, v), removeItem: (k) => window.localStorage.removeItem(k) },
      online: () => navigator.onLine,
      newId,
      // a connection that hangs counts as offline; sending again is harmless
      fetch: (url, init) => fetch(url, { ...init, signal: typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(15_000) : undefined }),
    });
    window.addEventListener('storage', (e) => e.key === KEY && q.changed());
    browserQueue = q;
  }
  return browserQueue;
}
