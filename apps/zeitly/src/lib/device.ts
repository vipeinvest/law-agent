import 'server-only';
import { env } from './env';
import { hmac, randomToken, safeEqual } from './crypto';

/**
 * Remembers on which devices a person has signed in, so limits caused by others do not apply there.
 * The cookie holds one signed entry per person (`id.day.signature`, newest first) and no e-mail address;
 * it is no login and gives access to nothing.
 */
export const DEVICE_COOKIE = 'zt_device';
const DAYS = 365;
const MAX_PEOPLE = 20; // shared tablet

const today = () => Math.floor(Date.now() / 86_400_000);
const sign = (email: string, id: string, day: string) => hmac(env.sessionSecret || 'dev', `device:${email}:${id}:${day}`).slice(0, 32);

const entries = (cookie: string | null | undefined) =>
  (cookie ?? '')
    .split('~')
    .slice(0, MAX_PEOPLE)
    .filter((e) => /^[\w-]{1,32}\.\d{1,6}\.[0-9a-f]{32}$/.test(e));

function isFor(entry: string, email: string): boolean {
  const [id, day, signature] = entry.split('.');
  return Number(day) > today() - DAYS && safeEqual(signature, sign(email, id, day));
}

/** Id of this device when the person has signed in on it before, else null. */
export function knownDevice(cookie: string | null | undefined, email: string): string | null {
  return entries(cookie).find((e) => isFor(e, email))?.split('.')[0] ?? null;
}

/** New cookie value after a login. */
export function rememberDevice(cookie: string | null | undefined, email: string): string {
  const id = knownDevice(cookie, email) ?? randomToken(9);
  const day = String(today());
  return [`${id}.${day}.${sign(email, id, day)}`, ...entries(cookie).filter((e) => !isFor(e, email))].slice(0, MAX_PEOPLE).join('~');
}

export function deviceCookieOptions() {
  return { httpOnly: true, sameSite: 'lax' as const, secure: env.appUrl.startsWith('https://'), path: '/', maxAge: DAYS * 86400 };
}
