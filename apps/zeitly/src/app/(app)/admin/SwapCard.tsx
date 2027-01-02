import type { Db } from '@/db/client';
import type { Session } from '@/lib/auth';
import { swapWishes } from '@/lib/swaps';
import { Swaps } from './Swaps';

/** On its own, as every exchange is checked for both people and the page should not wait for that. */
export async function SwapCard({ db, s }: { db: Db; s: Session }) {
  return <Swaps wishes={await swapWishes(db, s)} />;
}
