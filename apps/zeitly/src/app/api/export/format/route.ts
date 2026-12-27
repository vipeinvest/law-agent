import { z } from 'zod';
import { getDb } from '@/db/client';
import { clientSchema, fileFormatSchema } from '@/domain/payroll-file';
import { fail, handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { saveFormat, setsFormat } from '@/lib/payroll-format';

export const dynamic = 'force-dynamic';

const schema = z.object({
  format: fileFormatSchema.nullable(),
  codes: z.record(z.string().max(30), z.string().trim().max(20)).default({}),
  firms: z.array(z.object({ account: z.string().uuid(), client: clientSchema })).min(1).max(200),
});

/** How the file for the payroll program looks. Changes no record, so it stays possible after the trial like the export itself. */
export const PUT = handler(async (req) => {
  const s = await apiSession(undefined, { afterTrial: 'open' });
  if (!s) return unauthorized();
  if (!setsFormat(s.user)) return fail(403, 'Keine Berechtigung.');
  const b = await parseBody(req, schema);
  if (new Set(b.firms.map((f) => f.account)).size !== b.firms.length) return fail(400, 'Eine Firma steht zweimal in der Liste.');
  return json({ saved: await saveFormat(await getDb(), s, clientIp(), b) });
});
