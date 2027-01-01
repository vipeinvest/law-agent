import { getDb } from '@/db/client';
import { handler, json, parseBody, unauthorized } from '@/lib/api';
import { apiSession, clientIp } from '@/lib/auth';
import { badWeatherSchema, enterBadWeather } from '@/lib/bad-weather';

export const dynamic = 'force-dynamic';

/** Hours lost to the weather for several people of the team, all of them or none. */
export const POST = handler(async (req) => {
  const s = await apiSession('manager');
  if (!s) return unauthorized();
  const b = await parseBody(req, badWeatherSchema);
  return json(await enterBadWeather(await getDb(), s, { id: s.user.id, email: s.user.email, ip: clientIp() }, b), { status: 201 });
});
