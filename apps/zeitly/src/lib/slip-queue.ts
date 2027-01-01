import type { SlipInput } from '@/domain/work-slip';

/** Signed slips that have not reached the server: in cellars and on building sites there is often no connection. */
export interface WaitingSlip {
  userId: string;
  slip: SlipInput;
  /** Why the server did not take it. */
  error?: string;
}
export interface SentSlip {
  request: string;
  id: string;
  no: number;
}
const KEY = 'fairhours:slips';
/** Told when something waits or is gone. */
export const SLIPS_CHANGED = 'zt:slips';

function read(): WaitingSlip[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list : [];
  } catch {
    return [];
  }
}
function write(list: WaitingSlip[]): boolean {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    return false; // blocked or full
  }
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SLIPS_CHANGED));
  return true;
}
export const waitingSlips = (userId: string): WaitingSlip[] => read().filter((w) => w.userId === userId);
/** False when this device cannot keep it: then it has to be sent right away. */
export const keepSlip = (userId: string, slip: SlipInput): boolean => write([...read().filter((w) => w.slip.request !== slip.request), { userId, slip }]);
export const dropSlip = (request: string): boolean => write(read().filter((w) => w.slip.request !== request));

/** The answer of the server, or null when there was none that counts. */
export async function sendSlip(slip: SlipInput): Promise<{ sent: SentSlip } | { error: string } | null> {
  const res = await fetch('/api/slips', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(slip) }).catch(() => null);
  const d = await res?.json().catch(() => null);
  if (res?.ok && d?.slip) return { sent: { request: slip.request, ...d.slip } };
  // signed out, too many at once or a server that is away: the same slip may be taken later
  if (!res || res.status >= 500 || [401, 408, 429].includes(res.status) || !d?.error) return null;
  return { error: d.error };
}
/** Sends what waits. Two windows may do it at the same time: the server knows a slip by its key. */
export async function sendSlips(userId: string): Promise<SentSlip[]> {
  const out: SentSlip[] = [];
  for (const { slip } of waitingSlips(userId)) {
    const r = await sendSlip(slip);
    if (!r) continue;
    if ('sent' in r) {
      out.push(r.sent);
      dropSlip(slip.request);
    } else write(read().map((w) => (w.slip.request === slip.request ? { ...w, error: r.error } : w)));
  }
  return out;
}
