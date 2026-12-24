import 'server-only';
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

export async function parseBody<S extends z.ZodTypeAny>(req: Request, schema: S): Promise<z.output<S>> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError(400, 'Ungültiger Request-Body.');
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new ApiError(400, 'Eingaben unvollständig oder ungültig.', parsed.error.flatten());
  return parsed.data;
}

/** Wrap a route handler: maps ApiError → JSON, logs unexpected errors. 503 means "try again later", 500 a fault of this request. */
export function handler(fn: (req: Request, ctx: { params: Record<string, string> }) => Promise<Response>) {
  return async (req: Request, ctx: { params: Record<string, string> }): Promise<Response> => {
    try {
      return await fn(req, ctx);
    } catch (e) {
      if (e instanceof ApiError) {
        const res = fail(e.status, e.message, e.details);
        const wait = (e.details as { retryAfterSeconds?: number } | undefined)?.retryAfterSeconds;
        if (e.status === 429 && wait) res.headers.set('retry-after', String(wait));
        return res;
      }
      console.error('[api]', req.method, new URL(req.url).pathname, e);
      if (isDbUnavailable(e)) return fail(503, 'Der Server ist gerade nicht erreichbar. Bitte in ein paar Minuten nochmals versuchen.');
      return fail(500, 'Interner Fehler.');
    }
  };
}

export const unauthorized = () => fail(401, 'Nicht angemeldet.');
export const forbidden = () => fail(403, 'Keine Berechtigung.');
