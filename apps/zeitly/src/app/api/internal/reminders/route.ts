import { getDb } from '@/db/client';
import { handler, json } from '@/lib/api';
import { assertOperator } from '@/lib/cron-auth';
import { tellOfClosing } from '@/lib/closing';
import { tellOfBackup } from '@/lib/backup-check';
import { mailContractDates } from '@/lib/contract-dates';
import { mailExpiring } from '@/lib/qualification-mails';
import { tellQuestions } from '@/lib/payroll-questions';
import { mailReady } from '@/lib/payroll-ready';
import { tellOfTrialEnd } from '@/lib/orders';
import { remindAll } from '@/lib/reminders';
import { remindOldVacation } from '@/lib/vacation-auto';

export const dynamic = 'force-dynamic';

/** Called every morning by the cron sidecar (docker-compose) – Authorization: Bearer $CRON_SECRET. */
export const POST = handler(async (req) => {
  assertOperator(req, 'CRON_SECRET');
  const db = await getDb();
  // the last one can take an hour; the one about vacation has much to do on two days of the year only
  const qualifications = await mailExpiring(db);
  const contracts = await mailContractDates(db);
  const payroll = await mailReady(db);
  const questions = await tellQuestions(db);
  const backup = await tellOfBackup(db);
  const trials = await tellOfTrialEnd(db);
  const closing = await tellOfClosing(db);
  const vacation = await remindOldVacation(db);
  const result = { ...(await remindAll(db)), qualifications, contracts, payroll, questions, backup, trials, closing, vacation };
  console.info('[reminders]', JSON.stringify(result));
  return json(result);
});
