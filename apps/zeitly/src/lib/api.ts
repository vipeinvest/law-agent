import 'server-only';
import { AsyncLocalStorage } from 'node:async_hooks';
import { NextResponse } from 'next/server';
import type { z } from 'zod';
import { isDbUnavailable } from '@/db/errors';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export function json<T>(data: T, init?: ResponseInit): NextResponse {
  return NextResponse.json(data, init);
}

export function fail(status: number, message: string, details?: unknown): NextResponse {
  return NextResponse.json({ error: message, details }, { status });
}

/** Control characters and halves of characters: nobody types them, and a workbook that holds one cannot be opened. */
// eslint-disable-next-line no-control-regex
const NO_TEXT = /[\u0001-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
export function clean(v: unknown): unknown {
  if (typeof v === 'string') return v.replace(NO_TEXT, '');
  if (Array.isArray(v)) return v.map(clean);
  return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clean(x)])) : v;
}

export async function parseBody<S extends z.ZodTypeAny>(req: Request, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, 'Ungültiger Request-Body.');
  }
  const parsed = schema.safeParse(clean(body));
  if (!parsed.success) throw new ApiError(400, 'Eingaben unvollständig oder ungültig.', parsed.error.flatten());
  return parsed.data;
}

/** Postgres: a value that is no id, date or number, or out of range, or a character that no text can hold. */
const BAD_VALUE = /^22(P02|P05|007|008|003|021)$/;

const current = new AsyncLocalStorage<string>();
/** Whether the request being handled may change data, by its method. */
export const isWrite = () => !['GET', 'HEAD'].includes(current.getStore() ?? 'GET');

/** Wrap a route handler: maps ApiError → JSON, logs unexpected errors. 503 means "try again later", 500 a fault of this request. */
export function handler(fn: (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>) {
  return async (req: Request, ctx: { params: Record<string, string> }): Promise<Response> => {
    // a browser says when another site sends the request; signing in or changing something only works from this app
    if (!['GET', 'HEAD'].includes(req.method) && req.headers.get('sec-fetch-site') === 'cross-site') return fail(403, 'Diese Anfrage kommt von einer anderen Seite.');
    try {
      return await current.run(req.method, () => fn(req, ctx));
    } catch (e) {
      if (e instanceof ApiError) {
        const res = fail(e.status, e.message, e.details);
        const wait = (e.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
        if (e.status === 429 && wait) res.headers.set('retry-after', String(wait));
        return res;
      }
      if (BAD_VALUE.test(String((e as { code?: unknown } | null)?.code ?? ''))) return fail(400, 'Ungültige Angabe.');
      // written for somebody or something that was removed at the same moment
      if ((e as { code?: unknown } | null)?.code === '23503') return fail(409, 'Das gibt es inzwischen nicht mehr. Bitte die Seite neu laden.');
      console.error('[api]', req.method, new URL(req.url).pathname, e);
      if (isDbUnavailable(e)) return fail(503, 'Der Server ist gerade nicht erreichbar. Bitte in ein paar Minuten nochmals versuchen.');
      return fail(500, 'Interner Fehler.');
    }
  };
}

export const unauthorized = () => fail(401, 'Nicht angemeldet.');
export const forbidden = () => fail(403, 'Keine Berechtigung.');
