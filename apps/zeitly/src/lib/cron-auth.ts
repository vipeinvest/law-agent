import 'server-only';
import { ApiError } from './api';
import { safeEqual } from './crypto';

/** For the operator's own calls, `Authorization: Bearer …`: CRON_SECRET for the nightly job, OPERATOR_SECRET for managing companies. */
export function assertOperator(req: Request, name: 'CRON_SECRET' | 'OPERATOR_SECRET'): void {
  const secret = process.env[name];
  if (!secret || !safeEqual(req.headers.get('authorization') ?? '', `Bearer ${secret}`)) throw new ApiError(401, 'Unauthorized');
}
