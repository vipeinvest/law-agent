import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { Landing } from '@/components/landing/Landing';
import { LANDING_DESCRIPTION, LANDING_TITLE } from '@/components/landing/metadata';
import { getSession, isManagerOrAbove } from '@/lib/auth';
import { signupOpen } from '@/lib/env';
import { publicPage } from '@/lib/public-page';

export const dynamic = 'force-dynamic';
export const generateMetadata = (): Metadata => ({ title: { absolute: LANDING_TITLE }, ...publicPage('/', LANDING_TITLE, LANDING_DESCRIPTION) });

export default async function Index() {
  const s = await getSession();
  if (!s) {
    if (signupOpen()) return <Landing signupHref="/registrieren" loginHref="/login" />;
    redirect('/login');
  }
  redirect(isManagerOrAbove(s.user) && s.user.role !== 'manager' ? '/admin' : '/app');
}
