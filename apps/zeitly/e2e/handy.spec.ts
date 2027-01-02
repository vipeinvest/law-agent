import { randomUUID } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { restAtThisHour } from '../tests/helpers/rest';
import { setOffline } from './offline';
import { signIn } from './sign-in';
import { holidayMap, statutoryHolidaysAT } from '../src/domain/holidays';
import { addDays, weekStart } from '../src/domain/time';
import { payslipPdf } from '../tests/helpers/payslips';

/**
 * Phone behaviour: offline clocking, hour inputs, layout at small widths.
 * Every test creates its own people, so the order of the tests and the demo accounts of the other suite do not matter.
 */

const TZ = 'Europe/Vienna';
const localDate = (d: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
const today = localDate(new Date());

/** Client addresses of their own: the login limit per address (20 codes per hour) stays independent of the other suite. */
const HEADERS = { 'x-forwarded-for': `10.77.${process.pid % 250}.${Date.now() % 250}` };
let logins = 0;
test.use({ extraHTTPHeaders: HEADERS });

const EMPLOYMENT = { weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: true, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2025-01-01' };
let seq = 0;

async function login(page: Page, email: string) {
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `10.78.${process.pid % 250}.${++logins % 250}` });
  if (!page.url().includes('/login')) await page.goto('/login');
  await signIn(page, email);
}

let ownerState: Awaited<ReturnType<BrowserContext['storageState']>>;
/** One owner login per run: a failed test starts a new worker, and codes per address are limited. */
const OWNER_FILE = path.join(os.tmpdir(), `zeitly-e2e-owner-${process.ppid}.json`);
test.beforeAll(async ({ browser, baseURL }) => {
  if (existsSync(OWNER_FILE)) {
    ownerState = JSON.parse(readFileSync(OWNER_FILE, 'utf8'));
    const probe = await browser.newContext({ storageState: ownerState, baseURL });
    const status = (await probe.request.get('/api/timer')).status();
    await probe.close();
    if (status === 200) return;
  }
  const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS });
  await login(await ctx.newPage(), 'inge.steiner@steinerfood.com');
  ownerState = await ctx.storageState();
  writeFileSync(OWNER_FILE, JSON.stringify(ownerState), { mode: 0o600 });
  await ctx.close();
});

async function ownerContext(browser: Browser, viewport = { width: 390, height: 844 }) {
  return browser.newContext({ storageState: ownerState, extraHTTPHeaders: HEADERS, viewport });
}

async function createPerson(browser: Browser, name: string, employment: Record<string, unknown> = {}): Promise<{ id: string; email: string }> {
  const ctx = await ownerContext(browser);
  const email = `handy.testperson.${process.pid}.${Date.now()}.${++seq}@steinerfood.com`;
  const res = await ctx.request.post('/api/admin/users', { data: { email, name, role: 'employee', personnelNo: null, managerId: null, sendInvite: false, sendOnboarding: false, employment: { ...EMPLOYMENT, ...employment } } });
  expect(res.status(), await res.text()).toBe(201);
  const id = (await res.json()).user.id as string;
  await ctx.close();
  return { id, email };
}

/** Opens /app so that the service worker holds the page for offline use. */
async function openForOffline(page: Page) {
  await page.goto('/app');
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  await page.reload();
  await page.waitForLoadState('networkidle');
}

/** Starts the clock and lets the page load anew after it: a refresh cut off by going offline would open the page again by itself. */
async function startAndSettle(page: Page) {
  // counted in the page: the browser lists a request there once its whole answer has arrived
  const loads = () => performance.getEntriesByType('resource').filter((e) => /\/app\?(.*&)?_rsc=/.test(e.name)).length;
  const before = await page.evaluate(loads);
  await page.getByTestId('timer-start').click();
  await expect(page.getByTestId('timer-stop')).toBeVisible();
  await expect.poll(() => page.evaluate(loads)).toBeGreaterThan(before);
}

type Entry = { note: string | null; start_at: string | null; end_at: string | null; duration_minutes: number | null };
async function entriesOf(req: APIRequestContext, date = today): Promise<Entry[]> {
  const from = localDate(new Date(Date.now() - 2 * 86400_000));
  const res = await req.get(`/api/entries?from=${from < date ? from : date}&to=${today}`);
  expect(res.status()).toBe(200);
  return (await res.json()).entries;
}

/** A client that shares the login but not the "offline" switch of the page. */
async function onlineClient(browser: Browser, ctx: BrowserContext) {
  return browser.newContext({ storageState: await ctx.storageState(), extraHTTPHeaders: HEADERS });
}

const hoursAgo = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();

test.describe('offline clocking', () => {
  test('after an offline reload the clock still runs, and one shift arrives as one entry', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Olga Offline');
    await login(page, p.email);
    await openForOffline(page);
    await setOffline(context, true);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await expect(page.getByTestId('queue-pending')).toContainText('1 Stempelung');
    await page.reload();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await expect(page.getByTestId('timer-break')).toBeVisible();
    await expect(page.getByTestId('timer-start')).toHaveCount(0);
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await expect(page.getByTestId('queue-pending')).toContainText('2 Stempelungen');
    await page.reload();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await setOffline(context, false);
    await expect(page.getByTestId('queue-pending')).toHaveCount(0);
    await expect(page.locator('li', { hasText: 'Stempel' })).toHaveCount(1);
    await expect.poll(async () => (await entriesOf(context.request)).length).toBe(1);
  });

  test('a clock started online is still shown as running after an offline reload', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Otto Online');
    await login(page, p.email);
    await openForOffline(page);
    await startAndSettle(page);
    await expect.poll(async () => (await (await context.request.get('/api/timer')).json()).running).toBe(true);
    await setOffline(context, true);
    await page.reload();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await expect(page.getByTestId('queue-pending')).toHaveCount(0);
  });

  test('waiting actions are sent when the page is opened again, without another tap', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Wilma Wieder');
    await login(page, p.email);
    await openForOffline(page);
    await setOffline(context, true);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('queue-pending')).toBeVisible();
    await page.close();
    await setOffline(context, false);
    const again = await context.newPage();
    await again.goto('/app');
    await expect.poll(async () => (await (await context.request.get('/api/timer')).json()).running).toBe(true);
    await expect(again.getByTestId('timer-stop')).toBeVisible();
  });

  test('an expired login keeps the actions, asks for the login and sends them afterwards', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Lea Login');
    await login(page, p.email);
    await openForOffline(page);
    await setOffline(context, true);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('queue-pending')).toContainText('2 Stempelungen');
    await context.clearCookies();
    await setOffline(context, false);
    await expect(page.getByTestId('queue-pending')).toContainText('Bitte melde dich an');
    await page.getByTestId('queue-pending').getByRole('link', { name: 'Anmelden' }).click();
    await page.waitForURL(/\/login/);
    await expect(page.getByTestId('queue-login-hint')).toContainText('2 Stempelungen');
    await login(page, p.email);
    await expect.poll(async () => (await entriesOf(context.request)).length).toBe(1);
    await page.goto('/app');
    await expect(page.getByTestId('queue-pending')).toHaveCount(0);
  });

  test('on a shared phone nobody sends the actions of somebody else', async ({ page, context, browser }) => {
    const a = await createPerson(browser, 'Anna Erste');
    const b = await createPerson(browser, 'Berta Zweite');
    await login(page, a.email);
    await openForOffline(page);
    await setOffline(context, true);
    await page.getByPlaceholder('Notiz (optional)').fill('ANNAS SCHICHT');
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await page.close();
    await context.clearCookies();
    await setOffline(context, false);

    const pb = await context.newPage();
    await login(pb, b.email);
    await pb.goto('/app');
    await pb.waitForLoadState('networkidle');
    await expect(pb.getByTestId('queue-pending')).toHaveCount(0);
    await startAndSettle(pb);
    await expect.poll(async () => (await (await context.request.get('/api/timer')).json()).running).toBe(true);
    expect((await entriesOf(context.request)).length).toBe(0);
    // her own clock is what she sees offline, not the page of the person before
    await setOffline(context, true);
    await pb.goto('/app');
    await expect(pb.getByRole('heading', { level: 1 })).toContainText('Berta');
    await expect(pb.getByTestId('timer-stop')).toBeVisible();
    await setOffline(context, false);
    await pb.close();

    await context.clearCookies();
    const pa = await context.newPage();
    await login(pa, a.email);
    await expect.poll(async () => (await entriesOf(context.request)).map((e) => e.note)).toEqual(['ANNAS SCHICHT']);
  });

  test('refused actions are listed and can be sent again or discarded', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Rita Ruecklauf');
    await login(page, p.email);
    await openForOffline(page);
    const other = await onlineClient(browser, context);
    await setOffline(context, true);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    // meanwhile the clock was started on another device
    expect((await other.request.post('/api/timer', { data: { action: 'start' } })).status()).toBe(200);
    await setOffline(context, false);
    const failed = page.getByTestId('queue-failed');
    await expect(failed).toContainText('Es läuft bereits eine Zeiterfassung.');
    await expect(failed.getByTestId('queue-failed-line')).toHaveCount(2);
    // the refused shift does not stop the clock of the other device
    expect((await (await other.request.get('/api/timer')).json()).running).toBe(true);
    await page.reload();
    await expect(failed.getByTestId('queue-failed-line')).toHaveCount(2);
    await page.waitForTimeout(1100);
    expect((await other.request.post('/api/timer', { data: { action: 'stop' } })).status()).toBe(200);
    await failed.getByRole('button', { name: 'Nochmals senden' }).click();
    await expect(failed).toHaveCount(0);
    await expect.poll(async () => (await entriesOf(other.request)).length).toBe(2);

    // second round: discard
    await openForOffline(page);
    await setOffline(context, true);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    expect((await other.request.post('/api/timer', { data: { action: 'start' } })).status()).toBe(200);
    await setOffline(context, false);
    await expect(failed.getByTestId('queue-failed-line')).toHaveCount(1);
    page.on('dialog', (d) => d.accept());
    await failed.getByRole('button', { name: 'Verwerfen' }).click();
    await expect(failed).toHaveCount(0);
    await page.reload();
    await expect(failed).toHaveCount(0);
    await other.close();
  });
});

/** Service worker of the first version: one store for pages and files, filled while installing. */
const FIRST_WORKER = `
const VERSION = 'fairhours-v1';
self.addEventListener('install', (e) => e.waitUntil(caches.open(VERSION).then((c) => c.addAll(['/app', '/login', '/manifest.webmanifest', '/icons/icon.svg']).catch(() => undefined)).then(() => self.skipWaiting())));
self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  const load = () => fetch(e.request).then((res) => { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); return res; });
  if (url.pathname.startsWith('/_next/static/')) e.respondWith(caches.match(e.request).then((hit) => hit || load()));
  else if (e.request.mode === 'navigate') e.respondWith(load().catch(() => caches.match(e.request).then((hit) => hit || caches.match('/app'))));
});`;

/** The app behind an address of its own that can hand out the first service worker. */
async function appWithFirstWorker(target: string) {
  let first = true;
  let gone: { status: number; path?: string } | null = null;
  const { hostname, port } = new URL(target);
  const server = createServer((req, res) => {
    if (req.url === '/sw.js' && first) return void res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-cache' }).end(FIRST_WORKER);
    if (gone && (!gone.path || new URL(req.url!, target).pathname === gone.path)) return void res.writeHead(gone.status, { 'content-type': 'text/plain; charset=utf-8' }).end('no server'); // what a proxy says
    const up = httpRequest({ host: hostname, port, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode!, r.headers);
      r.pipe(res);
    });
    up.on('error', () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, update: () => void (first = false), answer: (status: number | null, path?: string) => void (gone = status ? { status, path } : null), close: () => server.close() };
}

test('after an update of the app one visit online is enough for the next offline start', async ({ browser, baseURL }) => {
  const p = await createPerson(browser, 'Uwe Update');
  const app = await appWithFirstWorker(baseURL!);
  const ctx = await browser.newContext({ baseURL: app.url, extraHTTPHeaders: HEADERS });
  const before = await ctx.newPage();
  await login(before, p.email);
  await openForOffline(before);
  expect(await before.evaluate(async () => !!(await (await caches.open('fairhours-v1')).match('/app')))).toBe(true);
  await before.close();

  app.update();
  const page = await ctx.newPage();
  await page.goto('/app');
  await expect.poll(() => page.evaluate(async () => (await caches.keys()).includes('fairhours-v1'))).toBe(false);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(500);
  await page.close();

  await setOffline(ctx, true);
  const offline = await ctx.newPage();
  await offline.goto('/app');
  await offline.getByTestId('timer-start').click();
  await expect(offline.getByTestId('timer-stop')).toBeVisible();
  await expect(offline.getByTestId('queue-pending')).toContainText('1 Stempelung');
  await ctx.close();
  app.close();
});

test('while the server is away the clock page opens all the same, and the start arrives later', async ({ browser, baseURL }) => {
  const p = await createPerson(browser, 'Selma Server');
  const app = await appWithFirstWorker(baseURL!);
  app.update();
  const ctx = await browser.newContext({ baseURL: app.url, extraHTTPHeaders: HEADERS });
  const page = await ctx.newPage();
  await login(page, p.email);
  await openForOffline(page);
  await expect(page.getByText('Der Server antwortet gerade nicht.')).toHaveCount(0);
  for (const [status, path] of [[502, '/app'], [404, '/app/monat']] as const) {
    app.answer(status);
    await page.goto(path);
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await expect(page.getByText('Der Server antwortet gerade nicht. Start/Stopp wird gespeichert')).toBeVisible();
  }
  await page.getByTestId('timer-start').click();
  await expect(page.getByTestId('queue-pending')).toContainText('1 Stempelung');
  app.answer(null);
  await page.reload();
  await expect(page.getByTestId('queue-pending')).toHaveCount(0);
  await expect(page.getByText('Der Server antwortet gerade nicht.')).toHaveCount(0);
  expect((await (await ctx.request.get('/api/timer')).json()).running).toBe(true);
  await ctx.close();
  app.close();
});

test('when only the clock page fails, the stored one stays and what is tapped is booked', async ({ browser, baseURL }) => {
  const p = await createPerson(browser, 'Fatma Fehler');
  const app = await appWithFirstWorker(baseURL!);
  app.update();
  const ctx = await browser.newContext({ baseURL: app.url, extraHTTPHeaders: HEADERS });
  const page = await ctx.newPage();
  await login(page, p.email);
  await openForOffline(page);
  app.answer(500, '/app');
  await page.goto('/app');
  await expect(page.getByText('Der Server antwortet gerade nicht. Start/Stopp')).toBeVisible();
  await page.getByTestId('timer-start').click();
  await expect.poll(async () => (await (await ctx.request.get('/api/timer')).json()).running).toBe(true);
  await page.waitForTimeout(1500); // a refresh would take the clock away
  await expect(page.getByTestId('timer-stop')).toBeVisible();
  await expect(page.getByTestId('error-page')).toHaveCount(0);

  // signing out needs the server and says so; the page of a person whose login has ended does not stay on the device
  app.answer(502);
  await page.goto('/app/profil');
  await page.waitForURL('**/app');
  const stored = () => page.evaluate(async () => (await (await caches.open('fairhours-pages-v2')).keys()).map((r) => new URL(r.url).pathname));
  app.answer(null);
  await page.goto('/app/profil');
  app.answer(502);
  await page.getByRole('main').getByRole('button', { name: 'Abmelden' }).click();
  await expect(page.getByText('Du bist noch angemeldet: Der Server antwortet gerade nicht.')).toBeVisible();
  expect(await stored()).toContain('/app');
  app.answer(null);
  await ctx.clearCookies();
  await page.goto('/app');
  await page.waitForURL(/\/login/);
  await expect.poll(stored).toEqual([]);
  await ctx.close();
  app.close();
});

test('a page that does not exist says so in the language of the person and leads back', async ({ page, browser }) => {
  expect((await page.goto('/gibt-es-nicht'))!.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'Diese Seite gibt es nicht.' })).toBeVisible();
  await page.context().addCookies([{ name: 'zt_lang', value: 'tr', url: page.url() }]);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Böyle bir sayfa yok.' })).toBeVisible();
  const ctx = await ownerContext(browser);
  const office = await ctx.newPage();
  await office.goto('/admin/mitarbeiter/00000000-0000-4000-8000-000000000000');
  await expect(office.getByRole('heading', { name: 'Diese Seite gibt es nicht.' })).toBeVisible();
  await expect(office.getByRole('link', { name: 'Freigaben' }).locator('visible=true')).toHaveCount(1); // the menu stays
  await office.getByRole('link', { name: 'Zur Startseite' }).click();
  await office.waitForURL('**/admin');
  await ctx.close();
});

test.describe('waiting and refused actions', () => {
  const running = async (req: APIRequestContext) => (await (await req.get('/api/timer')).json()).running as boolean;
  const tryAgain = (page: Page) => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));

  for (const status of [500, 503]) {
    test(`an outage of the server (${status}) keeps the start waiting until it is booked`, async ({ page, context, browser }) => {
      const p = await createPerson(browser, 'Doris Ausfall');
      await login(page, p.email);
      await page.goto('/app');
      await page.waitForLoadState('networkidle');
      let attempts = 0;
      await page.route('**/api/timer', (r) => {
        attempts++;
        return r.fulfill({ status, contentType: 'application/json', body: '{"error":"x"}' });
      });
      await page.getByTestId('timer-start').click();
      await expect(page.getByTestId('queue-pending')).toContainText('Der Server antwortet gerade nicht');
      for (let i = 2; i <= 8; i++) {
        await tryAgain(page);
        await expect.poll(() => attempts).toBeGreaterThanOrEqual(i);
      }
      await expect(page.getByTestId('timer-stop')).toBeVisible();
      await expect(page.getByTestId('queue-failed')).toHaveCount(0);
      await page.unroute('**/api/timer');
      await page.getByRole('button', { name: 'Jetzt senden' }).click();
      await expect(page.getByTestId('queue-pending')).toHaveCount(0);
      expect(await running(context.request)).toBe(true);
    });
  }

  test('a refused tap is listed when the person has moved on to another page', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Carla Wechsel');
    await login(page, p.email);
    await page.goto('/app');
    await page.waitForLoadState('networkidle');
    const week = page.getByRole('link', { name: 'Woche' }).locator('visible=true');
    const failed = page.getByTestId('queue-failed');
    expect((await context.request.post('/api/timer', { data: { action: 'start' } })).status()).toBe(200);

    // the answer comes when the next page is already open
    await page.route('**/api/timer', async (r) => {
      await new Promise((done) => setTimeout(done, 1500));
      await r.continue();
    });
    await page.getByTestId('timer-start').click();
    await week.click();
    await page.waitForURL(/woche/);
    await expect(failed).toContainText('Es läuft bereits eine Zeiterfassung.');
    await expect(failed.getByTestId('queue-failed-line')).toHaveCount(1);
    page.on('dialog', (d) => d.accept());
    await failed.getByRole('button', { name: 'Verwerfen', exact: true }).click();
    await expect(failed).toHaveCount(0);
    await page.unroute('**/api/timer');
  });

  test('a refusal that was on the screen only for a moment is listed on the next page', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Mona Moment');
    await login(page, p.email);
    await page.goto('/app');
    await page.waitForLoadState('networkidle');
    expect((await context.request.post('/api/timer', { data: { action: 'start' } })).status()).toBe(200);
    await page.getByTestId('timer-start').click();
    await expect(page.getByText('Es läuft bereits eine Zeiterfassung.')).toBeVisible();
    await expect(page.getByTestId('queue-failed')).toHaveCount(0);
    await page.getByRole('link', { name: 'Woche' }).locator('visible=true').click();
    await page.waitForURL(/woche/);
    await expect(page.getByTestId('queue-failed')).toContainText('Es läuft bereits eine Zeiterfassung.');
  });

  test('a stop that is too old names the running clock and lets the person discard it', async ({ page, context, browser }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const p = await createPerson(browser, 'Gerd Wochenende');
    await login(page, p.email);
    expect((await context.request.post('/api/timer', { data: { action: 'start', at: hoursAgo(9) } })).status()).toBe(200);
    await openForOffline(page);
    await setOffline(context, true);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    // the phone gets its connection back days later
    await page.evaluate((at) => {
      const s = JSON.parse(localStorage['zt:queue:v2']);
      s.pending[0].body.at = at;
      localStorage['zt:queue:v2'] = JSON.stringify(s);
    }, hoursAgo(37));
    await setOffline(context, false);
    const failed = page.getByTestId('queue-failed');
    await expect(failed).toContainText('Älter als 36 Stunden');
    await expect(failed.getByTestId('queue-clock-running')).toContainText('Die Uhr läuft noch, seit');
    await expect(failed.getByRole('button', { name: 'Nochmals senden' })).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    page.on('dialog', (d) => d.accept());
    await failed.getByRole('button', { name: 'Uhr verwerfen' }).click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await expect(failed.getByTestId('queue-clock-running')).toHaveCount(0);
    // the times stay on the list until the person has entered them
    await expect(failed).toContainText('Uhr gestartet');
    expect(await running(context.request)).toBe(false);
    expect(await entriesOf(context.request)).toEqual([]);
    await failed.getByRole('button', { name: 'Verwerfen', exact: true }).click();
    await expect(failed).toHaveCount(0);
  });

  test('a clock that was forgotten asks for the end instead of booking the night', async ({ page, context, browser }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const p = await createPerson(browser, 'Vera Vergessen');
    await login(page, p.email);
    const start = hoursAgo(20);
    expect((await context.request.post('/api/timer', { data: { action: 'start', at: start } })).status()).toBe(200);
    await page.reload();
    const card = page.getByTestId('timer-forgotten');
    await expect(card).toContainText('Ausstempeln vergessen?');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    // three hours after the start, whatever the time of day is
    const end = new Date(new Date(start).getTime() + 3 * 3600_000).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Vienna' });
    await card.getByLabel('Arbeitsende').fill(end);
    await card.getByLabel('Pause (min)').fill('30');
    if (process.env.SHOT) await card.screenshot({ path: `${process.env.SHOT}/vergessen.png` });
    await card.getByRole('button', { name: 'Buchen' }).click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    expect(await running(context.request)).toBe(false);
    expect(await entriesOf(context.request)).toHaveLength(1);
  });

  test('after a very long clock the person is asked whether they left earlier', async ({ page, context, browser }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    const p = await createPerson(browser, 'Lotte Lang');
    await login(page, p.email);
    expect((await context.request.post('/api/timer', { data: { action: 'start', at: hoursAgo(12) } })).status()).toBe(200);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.getByTestId('timer-stop').click();
    const hint = page.getByTestId('timer-long');
    await expect(hint).toContainText('Hast du schon früher aufgehört?');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/langeuhr.png` });
    await hint.getByRole('link', { name: 'Zeit ausbessern' }).click();
    await expect(page).toHaveURL(/\/app\/woche\?d=/);
  });

  test('a waiting stop does not end a clock that was started later on another device', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Hanna Zweitgeraet');
    await login(page, p.email);
    await openForOffline(page);
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await expect.poll(() => running(context.request)).toBe(true);
    await page.waitForLoadState('networkidle');
    const other = await onlineClient(browser, context);
    await setOffline(context, true);
    await page.waitForTimeout(1100);
    expect((await other.request.post('/api/timer', { data: { action: 'stop' } })).status()).toBe(200);
    expect((await other.request.post('/api/timer', { data: { action: 'start' } })).status()).toBe(200);
    await page.waitForTimeout(1100);
    await page.getByTestId('timer-stop').click();
    await expect(page.getByTestId('timer-start')).toBeVisible();
    await setOffline(context, false);
    await expect(page.getByTestId('queue-failed')).toContainText('Inzwischen läuft eine andere');
    await expect(page.getByTestId('queue-clock-running')).toHaveCount(0);
    expect(await running(other.request)).toBe(true);
    expect(await entriesOf(other.request)).toHaveLength(1);
    // the phone shows the clock that really runs
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    await other.close();
  });
});

test.describe('hour inputs', () => {
  test('weekly hours: Enter saves what is visible, usual spellings work, nonsense is refused', async ({ browser }) => {
    const p = await createPerson(browser, 'Sonja Stunden', { weeklyMinutes: 1800 });
    const ctx = await ownerContext(browser);
    const page = await ctx.newPage();
    const url = `/admin/mitarbeiter/${p.id}?tab=stammdaten`;
    const field = page.getByLabel('Wochenstunden laut Vertrag');
    for (const [typed, shown] of [['40', '40'], ['38,5h', '38,5'], ['38.5', '38,5'], ['38:30', '38,5'], ['38,5', '38,5']]) {
      await page.goto(url);
      await page.waitForLoadState('networkidle');
      await field.fill(typed);
      await field.press('Enter');
      await expect(page.getByText('Gespeichert.')).toBeVisible();
      await page.reload();
      await expect(field, typed).toHaveValue(shown);
    }
    for (const bad of ['abc', '', '385']) {
      await field.fill(bad);
      await page.getByRole('button', { name: 'Speichern' }).click();
      await expect(page.getByTestId('form-message')).toContainText('Wochenstunden');
      await expect(page.getByText('Gespeichert.')).toHaveCount(0);
      await page.reload();
      await expect(field, `after "${bad}"`).toHaveValue('38,5');
    }
    const balance = page.getByLabel('Zeitkonto-Startsaldo (Stunden)');
    await page.waitForLoadState('networkidle');
    await balance.fill('-3,5');
    // the form says what happens to the account; "no" saves nothing
    const asked: string[] = [];
    for (const yes of [false, true]) {
      page.once('dialog', (d) => {
        asked.push(d.message());
        return yes ? d.accept() : d.dismiss();
      });
      await balance.press('Enter');
      await expect.poll(() => asked.length).toBe(yes ? 2 : 1);
      await expect(page.getByRole('button', { name: 'Speichern' })).toBeEnabled();
      await expect(page.getByText('Gespeichert.')).toHaveCount(yes ? 1 : 0);
    }
    expect(asked[1]).toMatch(/Stand gestern.* von .?0:00 h auf .3:30 h/);
    await page.reload();
    await expect(balance).toHaveValue('-3,5');
    await ctx.close();
  });

  test('a new contract asks from when it applies and keeps the one before', async ({ browser }) => {
    const p = await createPerson(browser, 'Vera Vertrag', { weeklyMinutes: 2400, gleitzeit: false, startDate: '2026-01-01', trackingStart: '2026-01-01' });
    const ctx = await ownerContext(browser);
    const page = await ctx.newPage();
    page.on('dialog', (d) => d.accept());
    await page.goto(`/admin/mitarbeiter/${p.id}?tab=stammdaten`);
    await page.waitForLoadState('networkidle');
    const ask = page.getByTestId('contract-from');
    const save = page.getByRole('button', { name: 'Speichern' });
    await expect(ask).toHaveCount(0);
    await page.getByLabel('Wochenstunden laut Vertrag').fill('20');
    await expect(ask).toContainText('Bisher: 40:00 h, Mo–Fr. Neu: 20:00 h, Mo–Fr.');
    await save.click();
    await expect(page.getByTestId('form-message')).toContainText('ab wann der neue Vertrag gilt');
    await page.getByLabel('Neuer Vertrag gilt ab').fill('2026-03-01');
    await save.click();
    await expect(page.getByText('Gespeichert.')).toBeVisible();
    await expect(ask).toHaveCount(0);
    await page.reload();
    await page.waitForLoadState('networkidle');
    await expect(page.getByTestId('earlier-contracts')).toContainText('bis 28.2.2026: 40:00 h, Mo–Fr');
    // a day before the last change replaces it, and the form says so
    await page.getByLabel('Wochenstunden laut Vertrag').fill('30');
    await page.getByLabel('Neuer Vertrag gilt ab').fill('2025-12-01');
    await save.click();
    await expect(page.getByTestId('form-message')).toContainText('vor dem Eintritt');
    await page.getByLabel('Neuer Vertrag gilt ab').fill('2026-02-01');
    await expect(ask).toContainText('entfällt der bisherige Vertrag ab 1.3.2026');
    await save.click();
    await expect(page.getByText('Gespeichert.')).toBeVisible();
    await expect(page.getByTestId('earlier-contracts')).toContainText('bis 31.1.2026: 40:00 h, Mo–Fr');
    await expect(page.getByTestId('earlier-contracts')).not.toContainText('28.2.2026');
    // removing one and entering another at once would leave open what applies before
    await page.getByRole('button', { name: 'Vertrag bis 31.1.2026 entfernen' }).click();
    await page.getByLabel('Wochenstunden laut Vertrag').fill('20');
    await page.getByLabel('Neuer Vertrag gilt ab').fill('2026-05-01');
    await save.click();
    await expect(page.getByTestId('form-message')).toContainText('beides nacheinander');
    await ask.getByRole('radio', { name: /Korrektur/ }).check();
    await save.click();
    await expect(page.getByText('Gespeichert.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('Wochenstunden laut Vertrag')).toHaveValue('20');
    await expect(page.getByTestId('earlier-contracts')).toHaveCount(0);
    await ctx.close();
  });

  test('working-time rules: an unclear hour value is refused and named', async ({ browser }) => {
    const ctx = await ownerContext(browser);
    const page = await ctx.newPage();
    await page.goto('/admin/einstellungen');
    await page.waitForLoadState('networkidle');
    const field = page.getByLabel('Normalarbeitszeit / Woche (h)');
    const before = await field.inputValue();
    for (const bad of ['abc', '', '90']) {
      await field.fill(bad);
      await page.getByRole('button', { name: 'Regeln speichern' }).click();
      await expect(page.getByText(/Nicht gespeichert: .*Normalarbeitszeit \/ Woche/)).toBeVisible();
    }
    await page.reload();
    await expect(field).toHaveValue(before);
    await ctx.close();
  });

  test('duration only: 730, 7,5 and 7:30 are booked as 7 h 30 min, 7.30 asks back', async ({ page, context, browser }) => {
    const p = await createPerson(browser, 'Dora Dauer', { recordMode: 'duration_only' });
    await login(page, p.email);
    await page.goto('/app');
    await page.waitForLoadState('networkidle');
    // beside the places the list of projects must stay wide enough to read, also where letters are wider
    for (const width of [360, 390, 412]) {
      await page.setViewportSize({ width, height: 780 });
      for (const spacing of ['0', '0.03em', '0.06em']) {
        await page.addStyleTag({ content: `* { letter-spacing: ${spacing} !important; }` });
        expect((await page.getByLabel('Projekt', { exact: true }).boundingBox())!.width, `${width} px, ${spacing}`).toBeGreaterThan(140);
      }
    }
    const field = page.getByLabel('Dauer', { exact: true });
    const booked = async () => (await entriesOf(context.request)).map((e) => e.duration_minutes);
    let n = 0;
    for (const typed of ['730', '7,5', '7:30']) {
      await field.fill(typed);
      await expect(page.getByTestId('duration-hint')).toContainText('7 Std 30 Min');
      await field.press('Enter');
      n++;
      await expect.poll(booked).toEqual(Array(n).fill(450));
      await expect(field).toHaveValue('');
    }
    await field.fill('7.30');
    await page.getByRole('button', { name: 'Buchen' }).click();
    await page.waitForTimeout(400);
    expect(await booked()).toHaveLength(n);
    await expect(page.getByRole('button', { name: '7 Std 18 Min' })).toBeVisible();
    await page.getByRole('button', { name: '7 Std 30 Min' }).click();
    await page.getByRole('button', { name: 'Buchen' }).click();
    await expect.poll(booked).toEqual(Array(n + 1).fill(450));
  });
});

test.describe('small screens', () => {
  for (const width of [320, 360, 375, 390]) {
    test(`the clock buttons fit at ${width} px beyond 10 hours`, async ({ page, context, browser }) => {
      await page.setViewportSize({ width, height: 740 });
      const p = await createPerson(browser, 'Klara Klein');
      await login(page, p.email);
      await page.goto('/app');
      const fits = async (testid: string) => {
        const box = (await page.getByTestId(testid).boundingBox())!;
        const card = (await page.locator('section.card').filter({ has: page.getByTestId('timer-display') }).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(card.x);
        expect(box.x + box.width).toBeLessThanOrEqual(card.x + card.width);
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      };
      await fits('timer-start');
      const at = new Date(Date.now() - 11 * 3600_000).toISOString();
      expect((await context.request.post('/api/timer', { data: { action: 'start', at } })).status()).toBe(200);
      await page.goto('/app');
      await expect(page.getByTestId('timer-display')).toContainText('11:00');
      await fits('timer-stop');
      await fits('timer-break');
      await fits('timer-display');
    });
  }

  test('every admin page is reachable on the phone, and so is the logout', async ({ browser }) => {
    const ctx = await ownerContext(browser);
    const page = await ctx.newPage();
    for (const [label, path] of [['Team', '/admin'], ['Freigaben', '/admin/freigaben'], ['Dienstplan', '/admin/dienstplan'], ['Export', '/admin/export'], ['Abwesenheiten', '/admin/abwesenheiten'], ['Mitteilungen', '/admin/mitteilungen'], ['Dokumente', '/admin/dokumente'], ['Mitarbeiter', '/admin/mitarbeiter'], ['Kosten', '/admin/kosten'], ['Projekte', '/admin/projekte'], ['Import', '/admin/import'], ['Einstellungen', '/admin/einstellungen'], ['Protokoll', '/admin/protokoll']]) {
      await page.goto('/admin/freigaben');
      await page.waitForLoadState('networkidle');
      const nav = page.getByRole('navigation', { name: 'Hauptmenü' });
      const direct = nav.getByRole('link', { name: label });
      if (!(await direct.isVisible())) await nav.getByRole('button', { name: 'Mehr' }).click();
      // the page itself may have links of the same name
      await nav.or(page.getByRole('dialog')).getByRole('link', { name: label }).locator('visible=true').first().click();
      await expect(page, label).toHaveURL(new RegExp(`${path}$`));
    }
    await page.getByRole('navigation', { name: 'Hauptmenü' }).getByRole('button', { name: 'Mehr' }).click();
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Abmelden' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await ctx.close();
  });

  // Hungarian has the longest words; the pages of the office stay German
  for (const { width, lang } of [{ width: 360 }, { width: 390 }, { width: 360, lang: 'hu' }]) {
    test(`no page scrolls sideways at ${width} px${lang ? ` in the language ${lang}` : ''}`, async ({ browser }) => {
      const p = await createPerson(browser, 'Maximiliane Musterfrau-Oberhuber');
      const ctx = await ownerContext(browser, { width, height: 780 });
      const page = await ctx.newPage();
      if (lang) expect((await ctx.request.patch('/api/me', { data: { lang } })).status()).toBe(200);
      const tooWide: string[] = [];
      const own = ['/app', '/app/mitteilungen', '/app/dokumente', '/app/woche', '/app/monat', '/app/abwesenheiten', '/app/verfuegbarkeit', '/app/fahrten', '/app/dienstreisen', '/app/auslagen', '/app/arbeitsscheine', '/app/profil'];
      for (const path of lang ? own : ['/admin', '/admin/freigaben', '/admin/dienstplan', '/admin/rufbereitschaft', '/admin/mitarbeiter/arbeitszeit', '/admin/export', '/admin/export/pruefmappe', '/admin/export/importdatei', '/admin/auva-zuschuss', '/admin/all-in', '/admin/abwesenheiten', '/admin/mitarbeiter', '/admin/mitarbeiter/import', '/admin/mitarbeiter/angaben', `/admin/mitarbeiter/${p.id}`, `/admin/mitarbeiter/${p.id}?tab=urlaub`, `/admin/mitarbeiter/${p.id}?tab=stammdaten`, `/admin/mitarbeiter/${p.id}?tab=onboarding`, '/admin/mitarbeiter/neu', '/admin/kosten', '/admin/mitteilungen', '/admin/dokumente', '/admin/dokumente/neu', '/admin/projekte', '/admin/arbeitsscheine', '/admin/projekte/ohne', '/admin/import', '/admin/einstellungen', '/admin/protokoll', ...own]) {
        await page.goto(path);
        // phones use other fonts than this machine: letters that are about a tenth wider still have to fit
        for (const wider of [false, true]) {
          if (wider) await page.addStyleTag({ content: '* { letter-spacing: 0.06em !important; }' });
          const w = await page.evaluate(() => document.documentElement.scrollWidth);
          if (w > width) tooWide.push(`${path}${wider ? ' with wider letters' : ''}: ${w}`);
          const cut = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('main .card')).filter((c) => c.scrollWidth > c.clientWidth + 1 && getComputedStyle(c).overflowX === 'visible').map((c) => (c.textContent ?? '').slice(0, 40)));
          for (const c of cut) tooWide.push(`${path}${wider ? ' with wider letters' : ''}: "${c}" sticks out of its card`);
        }
      }
      if (lang) expect((await ctx.request.patch('/api/me', { data: { lang: 'de' } })).status()).toBe(200); // the owner is shared by all tests
      expect(tooWide).toEqual([]);
      await ctx.close();
    });
  }
});

test('the language chosen in the profile counts everywhere, also offline and on the login page', async ({ page, context, browser }) => {
  const p = await createPerson(browser, 'Aylin Yılmaz');
  await login(page, p.email);
  await openForOffline(page);
  await page.goto('/app/profil');
  await page.getByLabel('Sprache').selectOption('tr');
  await expect(page.getByRole('heading', { name: 'Profil', level: 1 })).toBeVisible();
  await expect(page.getByLabel('Dil', { exact: true })).toHaveValue('tr');
  await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
  await expect(page.getByText('Almanca metin bağlayıcıdır.')).toBeVisible();
  await page.waitForLoadState('networkidle');

  // the start page that is kept for offline use was renewed with the change
  await setOffline(context, true);
  await page.goto('/app');
  await expect(page.getByTestId('timer-start')).toHaveText('Başla');
  await page.getByTestId('timer-start').click();
  await expect(page.getByText('1 kayıt bekliyor, yeniden çevrimiçi olunca gönderilir.')).toBeVisible();
  await setOffline(context, false);
  await page.reload();
  await expect(page.getByText('kayıt bekliyor')).toHaveCount(0);
  await expect(page.getByTestId('timer-stop')).toHaveText('Bitir');
  await page.getByTestId('timer-stop').click();
  await expect(page.getByTestId('timer-start')).toBeVisible();
  await expect.poll(async () => (await entriesOf(context.request)).length).toBe(1);

  // a refusal of the server
  await page.goto('/app/abwesenheiten');
  for (let i = 0; i < 2; i++) expect([200, 201, 409]).toContain((await context.request.post('/api/absences', { data: { type: 'vacation', dateFrom: '2027-06-07', dateTo: '2027-06-07' } })).status());
  await page.locator('input[type=date]').first().fill('2027-06-07');
  await page.locator('input[type=date]').nth(1).fill('2027-06-07');
  await page.getByRole('button', { name: 'Talep et' }).click();
  await expect(page.getByText('7.6.2027 için zaten talep var: Yıllık izin (Urlaub).')).toBeVisible();

  await context.clearCookies({ name: 'zt_session' });
  await page.goto('/login');
  await expect(page.getByRole('heading', { name: 'Giriş yap' })).toBeVisible();
  await page.getByTestId('language').selectOption('ro');
  await expect(page.getByRole('heading', { name: 'Autentificare' })).toBeVisible();
});

test('week view: only the days of the submitted month are locked', async ({ page, context, browser }) => {
  const p = await createPerson(browser, 'Wanda Woche', { trackingStart: null });
  await login(page, p.email);
  const first = `${today.slice(0, 7)}-01`;
  const last = localDate(new Date(new Date(`${first}T12:00:00Z`).getTime() - 86400_000));
  const res = await context.request.post('/api/periods', { data: { action: 'submit', year: Number(last.slice(0, 4)), month: Number(last.slice(5, 7)), note: 'Noch nichts gebucht' } });
  expect(res.status(), await res.text()).toBe(200);
  for (const anchor of [last, first]) {
    await page.goto(`/app/woche?d=${anchor}`);
    const days = await page.locator('main section[id]').evaluateAll((els) => els.map((e) => ({ date: e.id, add: e.querySelectorAll('button[aria-label="Buchung hinzufügen"]').length })));
    expect(days).toHaveLength(7);
    for (const d of days) expect(d.add, d.date).toBe(d.date >= first && d.date <= today ? 1 : 0);
  }
});

test('import: a CSV from Excel comes in once, and as a whole out again', async ({ browser }) => {
  const name = `Jörg Übernahme ${Date.now()}`;
  await createPerson(browser, name);
  const ctx = await ownerContext(browser, { width: 390, height: 780 });
  const page = await ctx.newPage();
  const day = localDate(new Date(Date.now() - 3 * 86400_000)).split('-').reverse().join('.');
  const file = { name: 'stunden.csv', mimeType: 'text/csv', buffer: Buffer.from(`Datum;Mitarbeiter;Von;Bis;Pause\r\n${day};${name};08:00;16:30;30\r\n31.02.2026;${name};08:00;16:30;30\r\n`, 'latin1') };
  const preview = async () => {
    await page.goto('/admin/import');
    await page.waitForLoadState('networkidle');
    await page.locator('input[type=file]').setInputFiles(file);
    await page.getByRole('button', { name: '3. Prüfen (Vorschau)' }).click();
  };
  // without a name somebody is chosen, and the tax adviser has no times
  await page.goto('/admin/import');
  await page.waitForLoadState('networkidle');
  await page.locator('input[type=file]').setInputFiles({ ...file, buffer: Buffer.from(`Datum;Von;Bis;Pause\r\n${day};08:00;16:30;30\r\n`) });
  const whose = page.getByLabel('Alle Zeilen gehören zu').locator('option');
  await expect(whose.filter({ hasText: name })).toHaveCount(1);
  await expect(whose.filter({ hasText: 'Lohnverrechnung (Steuerberatung)' })).toHaveCount(0);
  const result = page.getByTestId('import-result');
  await preview();
  await expect(result).toContainText('1 Zeile importierbar');
  // the day that does not exist is named above
  await page.getByText('1 Zeile nicht gelesen').click();
  await expect(page.getByText(/31\.02\.2026.*Datum nicht erkannt/)).toBeVisible();
  await page.getByRole('button', { name: '4. Importieren' }).click();
  await expect(result).toContainText('1 Buchung importiert');
  await preview();
  await expect(result).toContainText('0 Zeilen importierbar · 1 schon vorhanden');
  await expect(page.getByRole('button', { name: '4. Importieren' })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  page.once('dialog', (d) => d.accept());
  await page.getByTestId('imports').getByRole('button', { name: 'Rückgängig machen' }).first().click();
  await expect(page.getByTestId('imports').getByText('Rückgängig gemacht').first()).toBeVisible();
  await preview();
  await expect(result).toContainText('1 Zeile importierbar');
  await ctx.close();
});

test('roster: a removed shift stays visible for the employee until the week is published', async ({ browser, page }) => {
  const p = await createPerson(browser, 'Rosa Dienstplan');
  const ctx = await ownerContext(browser, { width: 1280, height: 900 });
  const planner = await ctx.newPage();
  const monday = '2027-03-01';
  const api = (data: object) => ctx.request.post('/api/admin/shifts', { data });
  expect((await api({ action: 'upsert', shift: { userId: p.id, date: '2027-03-02', start: '08:00', end: '16:30', breakMinutes: 30 } })).status()).toBe(200);
  expect((await (await api({ action: 'publish', monday, force: true, notify: false })).json()).published).toBe(1);

  await planner.goto(`/admin/dienstplan?w=${monday}`);
  const row = planner.getByRole('row').filter({ hasText: 'Rosa Dienstplan' });
  await row.getByRole('button', { name: /08:00–16:30/ }).click();
  await planner.getByRole('button', { name: 'Schicht entfernen' }).click();
  await expect(planner.getByText('bis du die Woche veröffentlichst')).toBeVisible();
  await expect(row.getByTestId('plan-outdated')).toContainText('entfällt');

  // far enough away for no hint; this week with a draft is not
  await expect(planner.getByTestId('short-notice')).toHaveCount(0);
  const soon = await planner.context().newPage();
  const draft = (await (await api({ action: 'upsert', shift: { userId: p.id, date: today, start: '08:00', end: '10:00', breakMinutes: 0 } })).json()).shift;
  await soon.goto('/admin/dienstplan');
  await expect(soon.getByTestId('short-notice')).toContainText('§ 19c AZG');
  expect((await api({ action: 'delete', id: draft.id })).status()).toBe(200);
  await soon.close();

  await login(page, p.email);
  await page.goto('/app/woche?d=2027-03-02');
  await expect(page.getByTestId('plan-line')).toContainText('08:00 – 16:30');
  await planner.getByTestId('publish-week').click();
  await expect(planner.getByText('1 entfernt')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('plan-line')).toHaveCount(0);
  await ctx.close();
});

test('open points: missing days are settled on the phone, then the month is handed in and approved with others', async ({ browser }) => {
  const key = localDate(new Date(new Date(`${today.slice(0, 7)}-01T12:00:00Z`).getTime() - 86400_000)).slice(0, 7);
  const owner = await ownerContext(browser, { width: 1280, height: 900 });
  const names = ['Olga Offen', 'Pia Punkt'];
  for (const name of names) {
    const p = await createPerson(browser, name, { trackingStart: null });
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const phone = await ctx.newPage();
    await login(phone, p.email);
    await phone.goto(`/app/monat?m=${key}`);
    const open = phone.getByTestId('open-days');
    const days = await open.getByRole('button').count();
    expect(days).toBeGreaterThan(15);
    await phone.getByLabel('Ich bestätige, dass die Aufzeichnungen vollständig und richtig sind.').check();
    await expect(phone.getByTestId('submit-month')).toBeDisabled();
    // one day by hand, the rest as absence through the prepared form
    await open.getByRole('button').first().click();
    await phone.getByLabel('Beginn').fill('08:00');
    await phone.getByLabel('Ende').fill('12:00');
    await phone.getByRole('button', { name: 'Speichern' }).click();
    await expect(open.getByRole('button')).toHaveCount(days - 1);
    await open.getByRole('link', { name: 'War abwesend' }).first().click();
    await expect(phone.getByLabel('Von')).toHaveValue(new RegExp(`^${key}`));
    await phone.getByLabel('Bis').fill(localDate(new Date(Date.UTC(Number(key.slice(0, 4)), Number(key.slice(5)), 0, 12))));
    await phone.getByLabel('Art').selectOption('sick');
    await phone.getByRole('button', { name: 'Melden' }).click();
    await expect(phone.getByText(/Eingetragen|Antrag gesendet/)).toBeVisible();
    await ctx.close();
    const list = await owner.newPage();
    await list.goto('/admin/freigaben');
    const row = list.getByRole('listitem').filter({ hasText: name }).filter({ has: list.getByRole('button', { name: 'Genehmigen' }) });
    if (await row.count()) {
      await row.getByRole('button', { name: 'Genehmigen' }).click();
      await expect(row).toHaveCount(0);
    }
    await list.close();
    const again = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await again.newPage();
    await login(page, p.email);
    await page.goto(`/app/monat?m=${key}`);
    await expect(page.getByTestId('open-days')).toHaveCount(0);
    await page.getByLabel('Ich bestätige, dass die Aufzeichnungen vollständig und richtig sind.').check();
    await page.getByTestId('submit-month').click();
    await expect(page.getByText('Eingereicht', { exact: true })).toBeVisible();
    await again.close();
  }
  const page = await owner.newPage();
  await page.goto('/admin/freigaben');
  await page.getByTestId('approve-clean').click();
  const dialog = page.getByRole('dialog', { name: 'Monate freigeben' });
  for (const name of names) await expect(dialog).toContainText(name);
  await dialog.getByRole('button', { name: 'Jetzt freigeben' }).click();
  await expect(dialog).toHaveCount(0);
  for (const name of names) await expect(page.getByRole('listitem').filter({ hasText: `${name} ·` }).getByText('Freigegeben')).toBeVisible();
  await owner.close();
});

test('staff list: pasted from Excel, checked, and created in one go', async ({ browser }) => {
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  const n = Date.now();
  await page.goto('/admin/mitarbeiter/import');
  await page.getByLabel('Mitarbeiterliste').fill(`Name\tE-Mail\tWochenstunden\tBefristet bis\nLisa Liste\tliste.a.${n}@steinerfood.com\t38,5\t31.8.${new Date().getFullYear() + 2}\nLeo Liste\tliste.b.${n}@steinerfood.com\t20\nOlga Ohne ${n}\t\t40\nToni Tippfehler\ttoni@\t40\nBert Weg ${n}\t\t10\nSumme\t\t148,5`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  // the total is no person, and somebody who has left is not wanted either
  await expect(page.getByTestId('staff-summary')).toHaveText('4 Personen neu · 1 mit Problemen · 1 Zeile weggelassen');
  await page.getByRole('button', { name: `Bert Weg ${n} weglassen` }).click();
  await expect(page.getByTestId('staff-summary')).toHaveText('3 Personen neu · 1 mit Problemen · 2 Zeilen weggelassen');
  await expect(page.getByRole('row').filter({ hasText: 'Lisa Liste' })).toContainText(`befristet bis 31.8.${new Date().getFullYear() + 2}`);
  // all columns were recognised, so the choice of columns is only a line
  await expect(page.getByLabel('Wochenstunden')).toBeHidden();
  await page.getByText('Erkannt: Name aus „Name“, E-Mail aus „E-Mail“, Wochenstunden aus „Wochenstunden“, Befristet bis aus „Befristet bis“.').click();
  await page.getByLabel('Wochenstunden').selectOption('');
  await expect(page.getByRole('row').filter({ hasText: 'Leo Liste' })).not.toContainText('20:00');
  await page.getByLabel('Wochenstunden').selectOption({ label: 'Wochenstunden' });
  await expect(page.getByRole('row').filter({ hasText: 'Leo Liste' })).toContainText('20:00');
  // corrected on the spot, and changing days for everybody
  await page.getByLabel('E-Mail in Zeile 4').fill(`liste.d.${n}@steinerfood.com`);
  await page.getByLabel('E-Mail in Zeile 4').press('Enter');
  await expect(page.getByTestId('staff-summary')).toHaveText('4 Personen neu · 2 Zeilen weggelassen');
  await expect(page.getByTestId('staff-summary')).toBeFocused();
  await page.getByLabel(/An wechselnden Tagen/).check();
  await expect(page.getByRole('row').filter({ hasText: 'Leo Liste' })).toContainText('Dienstplan');
  await page.getByRole('button', { name: 'Sa', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Leo Liste' })).toContainText('Mo–Sa');
  await page.getByRole('button', { name: 'Sa', exact: true }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Leo Liste' })).toContainText('Mo–Fr');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/liste.png`, fullPage: true });
  await page.getByRole('button', { name: '4 Personen anlegen' }).click();
  await expect(page.getByTestId('staff-summary')).toHaveText('4 Personen angelegt · 2 Zeilen weggelassen');
  // the wrong list: back out of the company, and once more
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Rückgängig machen' }).click();
  await expect(page.getByTestId('staff-summary')).toHaveText('4 Personen neu · 2 Zeilen weggelassen');
  await page.getByRole('button', { name: '4 Personen anlegen' }).click();
  await expect(page.getByTestId('staff-summary')).toHaveText('4 Personen angelegt · 2 Zeilen weggelassen');
  await expect(page.getByRole('link', { name: 'PINs fürs Tablet vergeben' })).toBeVisible();
  await page.getByRole('link', { name: 'Zur Mitarbeiterliste' }).click();
  await expect(page.getByRole('link', { name: 'Leo Liste' }).first()).toBeVisible();
  await ctx.close();
});

test('vacation account: enter what is left, correct it, and decide a request knowing who else is away', async ({ page, context, browser }) => {
  const year = Number(localDate(new Date()).slice(0, 4)) + 1;
  // the first full week of March has no public holiday
  const monday = new Date(Date.UTC(year, 2, 1 + ((8 - new Date(Date.UTC(year, 2, 1)).getUTCDay()) % 7)));
  const day = (n: number) => new Date(monday.getTime() + n * 86400_000).toISOString().slice(0, 10);
  const p = await createPerson(browser, 'Ulla Urlaub', { startDate: '2020-01-01' });
  const other = await createPerson(browser, 'Gerd Gleichzeitig', { startDate: '2020-01-01' });
  const owner = await ownerContext(browser);
  const admin = await owner.newPage();
  expect((await owner.request.post('/api/absences', { data: { userId: other.id, type: 'sick', dateFrom: day(1), dateTo: day(1) } })).status()).toBe(201);

  await admin.goto(`/admin/mitarbeiter/${p.id}?tab=urlaub`);
  await admin.waitForLoadState('networkidle');
  await expect(admin.getByTestId('vacation-unknown')).toBeVisible();
  await admin.getByLabel('Offene Tage').fill('zwölf');
  await admin.getByRole('button', { name: 'Eintragen' }).click();
  await expect(admin.getByTestId('vacation-message')).toContainText('z. B. 12,5');
  await admin.getByLabel('Offene Tage').fill('12,5');
  await admin.getByRole('button', { name: 'Eintragen' }).click();
  await expect(admin.getByTestId('vacation-message')).toHaveText('Gespeichert.');
  await expect(admin.getByTestId('vacation-unknown')).toHaveCount(0);
  await expect(admin.getByTestId('vacation-years')).toContainText('12,5 Tage Übertrag');
  await admin.getByLabel('Tage (+ oder −)').fill('-2,5');
  await admin.getByLabel('Grund').fill('Auszahlung');
  await admin.getByRole('button', { name: 'Eintragen' }).click();
  await expect(admin.getByTestId('vacation-bookings')).toContainText('−2,5 Tage');
  await expect(admin.getByTestId('vacation-years')).toContainText('10 Tage Übertrag');

  await login(page, p.email);
  expect((await context.request.post('/api/absences', { data: { type: 'vacation', dateFrom: day(0), dateTo: day(4) } })).status()).toBe(201);
  await page.goto('/app/abwesenheiten');
  await expect(page.getByTestId('vacation-parts')).toContainText('Stand');
  await expect(page.getByText(`Für ${year} sind 5 Tage geplant, offen bleiben 30 von 35 Tagen`)).toBeVisible();

  await admin.goto('/admin/freigaben');
  const request = admin.locator('li').filter({ hasText: 'Ulla Urlaub' }).filter({ hasText: '5 Tage' });
  await expect(request).toContainText('es bleiben 30 Tage');
  await expect(request).toContainText('Gleichzeitig weg: Gerd Gleichzeitig');

  await admin.setViewportSize({ width: 1280, height: 800 });
  await admin.goto(`/admin/abwesenheiten?m=${day(0).slice(0, 7)}`);
  await expect(admin.getByRole('img', { name: /^Ulla Urlaub, .*Urlaub, beantragt$/ })).toHaveCount(5);
  await expect(admin.getByRole('img', { name: /^Gerd Gleichzeitig, .*Krankenstand$/ })).toHaveCount(1);
  await expect(admin.getByTestId('vacation-accounts')).toContainText('Ulla Urlaub');
  await admin.setViewportSize({ width: 360, height: 740 });
  await expect(admin.getByTestId('absence-list')).toContainText('Ulla Urlaub');
  // employees do not get there
  await page.goto('/admin/abwesenheiten');
  await expect(page).toHaveURL(/\/app/);
  await owner.close();
});

test('correction: asked for on the phone in a closed month, checked and taken over, and payroll gets the difference', async ({ page, browser }) => {
  const key = localDate(new Date(new Date(`${today.slice(0, 7)}-01T12:00:00Z`).getTime() - 86400_000)).slice(0, 7);
  const [year, month] = [Number(key.slice(0, 4)), Number(key.slice(5))];
  // the second Tuesday and Wednesday, no public holidays needed: hours beyond eight are overtime on any working day
  const first = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const day = (weekday: number) => `${key}-${String(1 + ((weekday - first + 7) % 7) + 7).padStart(2, '0')}`;
  const p = await createPerson(browser, 'Karla Korrektur', { weeklyMinutes: 2400, gleitzeit: false, startDate: `${key}-01`, trackingStart: null });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const post = async (path: string, data: object) => {
    const r = await owner.request.post(path, { data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  for (const w of [2, 3]) await post('/api/entries', { userId: p.id, date: day(w), start: '08:00', end: '16:30', breakMinutes: 30 });
  const { period } = await post('/api/periods', { action: 'approve', gapsSeen: true, userId: p.id, year, month });
  expect(await post('/api/periods', { action: 'export', year, month, periods: [{ id: period.id, approvedAt: period.approved_at }] })).toEqual({ count: 1, skipped: 0 });

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, p.email);
  await page.goto(`/app/monat?m=${key}`);
  await page.waitForLoadState('networkidle');
  const tuesday = page.locator(`[id="${day(2)}"]`);
  await tuesday.getByRole('button', { name: 'Korrektur beantragen' }).click();
  const form = page.getByRole('dialog');
  await expect(form).toContainText('schon abgeschlossen');
  await form.getByLabel('Ende').fill('18:30');
  await form.getByLabel('Grund').fill('Ausstempeln vergessen');
  await form.getByRole('button', { name: 'Beantragen', exact: true }).click();
  await expect(tuesday.getByTestId('asked')).toContainText('08:00 – 18:30 statt 08:00 – 16:30');
  await expect(tuesday.getByRole('button', { name: 'Korrektur beantragen' })).toHaveCount(0);
  // a second one is withdrawn again
  const wednesday = page.locator(`[id="${day(3)}"]`);
  await wednesday.getByRole('button', { name: 'Korrektur beantragen' }).click();
  await form.getByRole('button', { name: 'Löschen beantragen' }).click();
  await expect(form).toContainText('Bitte einen Grund angeben.');
  await form.getByLabel('Grund').fill('Irrtum');
  await form.getByRole('button', { name: 'Löschen beantragen' }).click();
  await expect(wednesday.getByTestId('asked')).toBeVisible();
  page.on('dialog', (d) => d.accept());
  await page.getByTestId('corrections').locator('li').filter({ hasText: 'löschen' }).getByRole('button', { name: 'Zurückziehen' }).click();
  await expect(wednesday.getByTestId('asked')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  // sick leave that was reported late, through the usual form
  await page.goto('/app/abwesenheiten');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Art').selectOption('sick');
  await page.getByLabel('Von').fill(day(4));
  await page.getByLabel('Bis').fill(day(4));
  await page.getByRole('button', { name: 'Melden' }).click();
  await page.getByLabel('Grund der Korrektur').fill('Bestätigung kam später');
  await page.getByRole('button', { name: 'Als Korrektur beantragen' }).click();
  await expect(page.getByTestId('corrections')).toContainText('Krankenstand');

  const admin = await owner.newPage();
  await admin.goto('/admin/freigaben');
  await admin.waitForLoadState('networkidle');
  const row = admin.getByTestId('correction').filter({ hasText: 'Karla Korrektur' }).filter({ hasText: '18:30' });
  await row.getByTestId('check-correction').click();
  const dialog = admin.getByRole('dialog', { name: 'Korrektur übernehmen' });
  await expect(dialog).toContainText('Überstunden');
  await expect(dialog).toContainText('Die Lohnverrechnung hat diesen Monat schon.');
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await dialog.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(row).toHaveCount(0);
  const sick = admin.getByTestId('correction').filter({ hasText: 'Karla Korrektur' });
  await sick.getByRole('button', { name: 'Ablehnen' }).click();
  await admin.getByLabel('Grund (sieht die Person, auch am Tablet)').fill('Bestätigung fehlt');
  await admin.getByRole('dialog').getByRole('button', { name: 'Ablehnen' }).click();
  await expect(sick).toHaveCount(0);

  await admin.goto('/admin/export');
  await admin.waitForLoadState('networkidle');
  await expect(admin.getByTestId('payroll-corrections').locator('li').filter({ hasText: 'Karla Korrektur' })).toContainText('+2 h');
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  admin.on('dialog', (d) => d.accept());
  await admin.getByRole('button', { name: /^Als exportiert markieren/ }).click();
  await expect(admin.getByText(/als exportiert markiert\./)).toBeVisible();
  await expect(admin.getByTestId('payroll-corrections')).toHaveCount(0);

  await page.goto(`/app/monat?m=${key}`);
  await expect(page.getByTestId('corrections')).toContainText('Antwort: Bestätigung fehlt');
  await expect(page.getByText('Exportiert', { exact: true })).toBeVisible();
  await owner.close();
});

test('a bonus for payroll, taken over into the next month', async ({ browser }) => {
  await createPerson(browser, 'Bodo Bonus', { startDate: '2026-01-01', recordsTime: false });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const page = await owner.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/admin/export?m=2026-02');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Eintragen' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Für wen').selectOption({ label: 'Bodo Bonus' });
  await form.getByLabel('Was').fill('Montagezulage');
  await form.getByLabel('Betrag oder Menge').fill('viel');
  await form.getByLabel('Lohnart (Nummer)').fill('4711');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('Bitte einen Betrag oder eine Menge angeben');
  await form.getByLabel('Betrag oder Menge').fill('1.250,50');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status')).toHaveText('Montagezulage (1.250,50 €) für Bodo Bonus eingetragen.');
  const list = page.getByTestId('pay-items');
  await expect(list).toContainText('4711 Montagezulage');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const csv = await (await page.request.get('/api/export/payroll?year=2026&month=2&format=csv')).text();
  expect(csv).toContain('Bodo Bonus;2026-02;4711;Montagezulage;1250,5;Euro');

  await page.goto('/admin/export?m=2026-03');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Vom Vormonat übernehmen' }).click();
  await expect(page.getByRole('status')).toContainText('1 Eintrag vom Vormonat übernommen');
  // the number of the wage type is known by now
  await page.getByRole('button', { name: 'Eintragen' }).click();
  await form.getByLabel('Was').fill('Montagezulage');
  await expect(form.getByLabel('Lohnart (Nummer)')).toHaveValue('4711');
  await form.getByLabel('Was').fill('Montagezulage Nacht');
  await expect(form.getByLabel('Lohnart (Nummer)')).toHaveValue('');
  await form.getByRole('button', { name: 'Schließen' }).click();
  await page.getByRole('button', { name: 'Montagezulage von Bodo Bonus entfernen' }).click();
  await expect(list).toHaveCount(0);
  await owner.close();
});

test('allowances are counted from the records and entered with one tap', async ({ browser }) => {
  const stamp = Date.now() % 1e6;
  const person = await createPerson(browser, `Zita Zulage ${stamp}`, { startDate: '2026-01-01', trackingStart: '2026-01-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  for (const date of ['2026-04-07', '2026-04-08', '2026-04-11']) expect((await owner.request.post('/api/entries', { data: { userId: person.id, date, start: '08:00', end: '13:00', type: 'work', location: 'field' } })).status()).toBeLessThan(300);
  const page = await owner.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/admin/export?m=2026-04');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Aus den Zeiten berechnen' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Name der Zulage').fill(`Außendienst ${stamp}`);
  await form.getByLabel('Für jeden Tag mit').selectOption({ label: 'Arbeit am Ort: Außendienst' });
  await form.getByLabel('An welchen Tagen').selectOption({ label: 'Montag bis Freitag, ohne Feiertage' });
  await form.getByLabel('Was gemeldet wird').selectOption({ label: 'Betrag je Tag' });
  await form.getByLabel('Euro je Tag').fill('12,50');
  await expect(form.getByLabel('Gilt ab')).toHaveValue('2026-04');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zulage-regel.png` });
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('je Tag am Ort „Außendienst“, nur Mo–Fr ohne Feiertage, 12,50 € je Tag, ab April 2026');
  // from the next month on another amount
  await form.getByRole('button', { name: `Außendienst ${stamp} ändern` }).click();
  await form.getByLabel('Euro je Tag').fill('15');
  await form.getByLabel('Gilt ab').selectOption({ label: 'Mai 2026' });
  await expect(form.getByText('Für die Monate davor bleibt es, wie es war.')).toBeVisible();
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('15,00 € je Tag, ab Mai 2026');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zulage-liste-regeln.png` });
  await form.getByRole('button', { name: 'Schließen' }).click();
  await expect(page.getByTestId('allowance-hint')).toContainText('noch nicht eingetragen');
  if (process.env.SHOT) await page.getByTestId('allowance-hint').scrollIntoViewIfNeeded();
  // whoever is about to send sees what is not in the files
  await expect(page.getByTestId('undecided').getByRole('link', { name: /Zulagen? aus den Zeiten/ })).toHaveAttribute('href', '#zulagen');
  if (process.env.SHOT) await page.getByTestId('undecided').screenshot({ path: `${process.env.SHOT}/nicht-dabei.png` });
  await page.getByRole('button', { name: 'Ansehen und übernehmen' }).click();
  const row = form.getByTestId('allowance-list').locator('li').filter({ hasText: `Zita Zulage ${stamp}` });
  await expect(row).toContainText('2 Tage');
  await expect(row).toContainText('25,00 €');
  await expect(row).toContainText('Monat nicht freigegeben');
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  await row.getByRole('checkbox').check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zulage-liste.png` });
  await form.getByRole('button', { name: '1 übernehmen' }).click();
  await expect(page.getByRole('status')).toHaveText('1 Eintrag aus den Zeiten übernommen.');
  await expect(page.getByTestId('pay-items')).toContainText(`Außendienst ${stamp}`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zulage-fertig.png`, fullPage: true });
  // the other tests of the company go on without it
  await page.getByRole('button', { name: 'Aus den Zeiten berechnen' }).click();
  await form.getByRole('button', { name: `Außendienst ${stamp} löschen` }).click();
  await expect(form.getByTestId('allowance-rules')).toHaveCount(0);
  // split shifts, and only days up to so many hours
  await form.getByRole('button', { name: 'Weitere Zulage' }).click();
  await form.getByLabel('Name der Zulage').fill(`Geteilt ${stamp}`);
  await form.getByLabel('Für jeden Tag mit').selectOption({ label: 'Geteilter Dienst' });
  await expect(form.getByLabel('Pause zwischen den Teilen')).toHaveValue('1,5');
  await form.getByLabel('Pause zwischen den Teilen').fill('3');
  await form.getByLabel('Ab wie vielen Stunden').fill('5');
  await form.getByLabel('Bis höchstens').fill('4');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('gleich viele oder mehr Stunden');
  await form.getByLabel('Bis höchstens').fill('9');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('je Tag mit geteiltem Dienst (Pause ab 3 h) ab 5 h bis 9 h');
  await form.getByRole('button', { name: `Geteilt ${stamp} löschen` }).click();
  await expect(form.getByTestId('allowance-rules')).toHaveCount(0);
  await owner.close();
});

test('the night supplement of hotels and restaurants is counted in thirds', async ({ browser }) => {
  const stamp = Date.now() % 1e6;
  const name = `Nachtarbeitszuschlag ${stamp}`;
  const person = await createPerson(browser, `Benno Bar ${stamp}`, { startDate: '2026-01-01', trackingStart: '2026-01-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  // until midnight nothing, until 01:30 a third, until 03:00 two
  for (const [date, end] of [['2026-05-05', '00:00'], ['2026-05-06', '01:30'], ['2026-05-07', '03:00']]) expect((await owner.request.post('/api/entries', { data: { userId: person.id, date, start: '18:00', end, type: 'work', location: 'office' } })).status()).toBe(201);
  const page = await owner.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/admin/export?m=2026-05');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Aus den Zeiten berechnen' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Für jeden Tag mit').selectOption({ label: 'Nachtarbeit im Gastgewerbe (0 bis 6 Uhr)' });
  await form.getByLabel('Euro für die ganze Nacht').fill('9');
  // nothing of it stays when it is something else after all
  await form.getByLabel('Für jeden Tag mit').selectOption({ label: 'Rufbereitschaft' });
  await expect(form.getByLabel('Name der Zulage')).toHaveValue('');
  await expect(form.getByLabel('Was gemeldet wird')).toHaveValue('st');
  await form.getByLabel('Für jeden Tag mit').selectOption({ label: 'Nachtarbeit im Gastgewerbe (0 bis 6 Uhr)' });
  await expect(form.getByLabel('Name der Zulage')).toHaveValue('Nachtarbeitszuschlag');
  await expect(form.getByLabel('An welchen Tagen')).toHaveCount(0);
  await form.getByLabel('Name der Zulage').fill(name);
  await form.getByLabel('Euro für die ganze Nacht').fill('28,50');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/gast-regel.png` });
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('28,50 € für die ganze Nacht');
  await form.getByRole('button', { name: 'Schließen' }).click();
  await page.getByRole('button', { name: 'Ansehen und übernehmen' }).click();
  const row = form.getByTestId('allowance-list').locator('li').filter({ hasText: `Benno Bar ${stamp}` });
  await expect(row).toContainText('2 Nächte');
  await expect(row).toContainText('28,50 €');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/gast-liste.png` });
  await form.getByRole('button', { name: 'Schließen' }).click();
  await page.getByRole('button', { name: 'Aus den Zeiten berechnen' }).click();
  await form.getByRole('button', { name: `${name} löschen` }).click();
  await expect(form.getByTestId('allowance-rules').filter({ hasText: name })).toHaveCount(0);
  // hours between two times, as shops need them
  const more = form.getByRole('button', { name: 'Weitere Zulage' });
  if (await more.isVisible()) await more.click();
  // all of a trade at once, and out again
  await form.getByRole('button', { name: 'Handel', exact: true }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('je Tag mit Arbeit zwischen 13:00 und 18:00 Uhr, nur Samstag ohne Feiertage');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/handel.png` });
  await expect(page.getByTestId('allowance-hint')).toContainText('noch nicht eingetragen');
  // a slow answer: the list of before is not opened meanwhile
  await page.route(/\/admin\/export\?.*_rsc=/, async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.continue().catch(() => {});
  });
  for (const rule of ['Mo–Fr 18:30 bis 20 Uhr', 'Mo–Fr ab 20 Uhr', 'Samstag 13 bis 18 Uhr']) {
    await form.getByRole('button', { name: `${rule} löschen` }).click();
    await expect(form.getByRole('button', { name: `${rule} löschen` })).toHaveCount(0);
  }
  if (await more.isVisible()) await more.click();
  await form.getByLabel('Name der Zulage').fill(`Abend ${stamp}`);
  await form.getByLabel('Für jeden Tag mit').selectOption({ label: 'Arbeit zu bestimmten Uhrzeiten' });
  await expect(form.getByLabel('Was gemeldet wird')).toHaveValue('h');
  await form.getByLabel('Von', { exact: true }).fill('18:30');
  await form.getByLabel('Bis', { exact: true }).fill('20:00');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/abend-regel.png` });
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('je Tag mit Arbeit zwischen 18:30 und 20:00 Uhr, gemeldet werden die Stunden');
  await form.getByRole('button', { name: 'Schließen' }).click();
  await page.getByRole('button', { name: 'Ansehen und übernehmen' }).click();
  await expect(row).toContainText('3 Tage');
  await expect(row).toContainText('4,5 h');
  await form.getByRole('button', { name: 'Schließen' }).click();
  await page.getByRole('button', { name: 'Aus den Zeiten berechnen' }).click();
  await form.getByRole('button', { name: `Abend ${stamp} löschen` }).click();
  await expect(form.getByTestId('allowance-rules').filter({ hasText: `Abend ${stamp}` })).toHaveCount(0);
  await owner.close();
});

test('a trip in the own car is entered on the phone and paid with the month', async ({ page, browser }) => {
  const shot = async (p: Page, name: string, full = false) => void (process.env.SHOT && (await p.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: full })));
  const stamp = Date.now() % 1e6;
  const person = await createPerson(browser, `Fritz Fahrer ${stamp}`, { startDate: '2026-01-01', trackingStart: null });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const office = await owner.newPage();
  await office.goto('/admin/einstellungen#fahrten');
  await office.waitForLoadState('networkidle');
  const settings = office.locator('#fahrten');
  await settings.getByLabel('Mitarbeiter:innen tragen Fahrten mit dem eigenen Fahrzeug ein').check();
  await expect(settings.getByLabel('Auto')).toHaveValue('0,50');
  await settings.getByLabel('Lohnart').fill('3010');
  await shot(office, 'fahrt-einstellung');
  await settings.getByRole('button', { name: 'Speichern' }).click();
  await expect(settings.getByRole('status')).toHaveText('Gespeichert.');

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, person.email);
  await page.getByRole('link', { name: 'Fahrt mit dem eigenen Fahrzeug' }).click();
  await page.getByRole('button', { name: 'Fahrt eintragen' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Startort').fill('Büro');
  await form.getByLabel('Ziel').fill('Linz');
  await form.getByLabel('Zweck').fill('Montage bei Kunde Huber');
  await form.getByLabel('Kilometer', { exact: true }).fill('viel');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('Kilometer als Zahl');
  await form.getByLabel('Kilometer', { exact: true }).fill('24,5');
  await form.getByLabel('Mitfahrende').selectOption('1');
  await expect(form.getByTestId('trip-amount')).toHaveText('Kilometergeld: 15,93 €');
  await shot(page, 'fahrt-formular');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByTestId('trips')).toContainText('Büro – Linz und zurück');
  // the same way again: only the date is left to check
  await page.getByTestId('usual-trips').getByRole('button').click();
  await expect(form.getByLabel('Zweck')).toHaveValue('Montage bei Kunde Huber');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByTestId('trips').locator('> li')).toHaveCount(2);
  await expect(page.getByTestId('trip-sum')).toContainText('31,86 €');
  await shot(page, 'fahrt-liste', true);

  await office.goto(`/admin/export?m=${today.slice(0, 7)}`);
  await office.waitForLoadState('networkidle');
  const row = office.getByTestId('open-trips').locator('> li').filter({ hasText: person.name });
  await expect(row).toContainText('2 Fahrten, 49 km');
  await expect(row).toContainText('doppelt eingetragen');
  await row.locator('summary').click();
  await row.getByRole('button', { name: /zurückgeben/ }).first().click();
  await office.getByRole('dialog').getByLabel('Grund').fill('Bitte den Kilometerstand ergänzen.');
  await shot(office, 'fahrt-zurueck');
  await office.getByRole('dialog').getByRole('button', { name: 'Zurückgeben' }).click();
  await expect(office.getByRole('status').filter({ hasText: 'zurückgegeben' })).toBeVisible();
  await expect(row).toContainText('1 Fahrt, 24,5 km');
  expect(await office.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await row.scrollIntoViewIfNeeded();
  await shot(office, 'fahrt-buero');
  await office.getByRole('button', { name: /€ übernehmen/ }).click();
  await expect(office.getByTestId('pay-items')).toContainText('3010 Kilometergeld');

  await page.reload();
  await expect(page.getByTestId('trips')).toContainText('Bitte den Kilometerstand ergänzen.');
  await expect(page.getByTestId('trips')).toContainText('abgerechnet');
  await expect(page.getByTestId('trips').getByRole('button', { name: 'Bearbeiten' })).toHaveCount(1);
  await shot(page, 'fahrt-fertig', true);
  await owner.close();
});

test('an expense is photographed on the phone, looked at in the office and paid with the wage', async ({ page, browser }) => {
  const shot = async (p: Page, name: string, full = false) => void (process.env.SHOT && (await p.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: full })));
  const stamp = Date.now() % 1e6;
  const person = await createPerson(browser, `Beate Beleg ${stamp}`, { startDate: '2026-01-01', trackingStart: null });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const office = await owner.newPage();
  await office.goto('/admin/einstellungen#auslagen');
  await office.waitForLoadState('networkidle');
  const settings = office.locator('#auslagen');
  await settings.getByLabel('Mitarbeiter:innen tragen Auslagen mit Beleg ein').check();
  await settings.getByLabel('Lohnart Auslagenersatz').fill('4100');
  await shot(office, 'auslage-einstellung');
  await settings.getByRole('button', { name: 'Speichern' }).click();
  await expect(settings.getByRole('status')).toHaveText('Gespeichert.');

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, person.email);
  // a photo as large as a phone takes it, with something to recognise it by
  const photo = await page.evaluate(async () => {
    const c = Object.assign(document.createElement('canvas'), { width: 3000, height: 4000 });
    const g = c.getContext('2d')!;
    g.fillStyle = '#fff';
    g.fillRect(0, 0, 3000, 4000);
    g.fillStyle = '#111';
    g.font = '300px sans-serif';
    ['BAUMARKT', 'Schrauben', 'Summe 24,90', '22.12.2026'].forEach((x, i) => g.fillText(x, 300, 700 + i * 700));
    return c.toDataURL('image/png').split(',')[1];
  });
  await page.getByRole('link', { name: 'Auslagen' }).click();
  await page.getByRole('button', { name: 'Auslage eintragen' }).click();
  const form = page.getByRole('dialog');
  await shot(page, 'auslage-leer');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('Betrag');
  await form.getByLabel('Foto', { exact: true }).setInputFiles({ name: 'IMG_1.png', mimeType: 'image/png', buffer: Buffer.from(photo, 'base64') });
  await expect(form.getByRole('img', { name: 'Foto vom Beleg' })).toBeVisible();
  await form.getByLabel('Betrag in €').fill('24,90');
  await form.getByLabel('Was war es?').selectOption({ label: 'Material und Werkzeug' });
  await form.getByLabel('Wofür?').fill('Schrauben für Kunde Huber');
  await shot(page, 'auslage-formular');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status')).toContainText('24,90 € gespeichert');
  // the connection breaks while the window is closed already: what was entered comes back, a long receipt stays wide enough
  const long = await page.evaluate(() => Object.assign(document.createElement('canvas'), { width: 1080, height: 9000 }).toDataURL('image/png').split(',')[1]);
  await page.getByRole('button', { name: 'Auslage eintragen' }).click();
  await form.getByLabel('Datei', { exact: true }).focus();
  await form.getByLabel('Datei', { exact: true }).setInputFiles({ name: 'lang.png', mimeType: '', buffer: Buffer.from(long, 'base64') });
  const small = form.getByRole('img', { name: 'Foto vom Beleg' });
  await expect(small).toBeVisible();
  expect(await small.evaluate((i: HTMLImageElement) => [i.naturalWidth, i.naturalHeight])).toEqual([1080, 9000]);
  await expect(form.getByRole('button', { name: /Größer anzeigen/ })).toBeFocused();
  await form.getByRole('button', { name: /Größer anzeigen/ }).click();
  await shot(page, 'auslage-gross');
  await form.getByRole('button', { name: /Kleiner anzeigen/ }).click();
  await form.getByLabel('Betrag in €').fill('189,60');
  await form.getByLabel('Was war es?').selectOption({ label: 'Material und Werkzeug' });
  await form.getByLabel('Wofür?').fill('Lange Liste');
  await page.route('**/api/expenses', async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.abort();
  });
  await form.getByRole('button', { name: 'Speichern' }).click();
  await page.keyboard.press('Escape');
  await expect(form).toHaveCount(0);
  await expect(form.getByRole('alert')).toContainText('Keine Verbindung');
  await expect(form.getByLabel('Betrag in €')).toHaveValue('189,60');
  await expect(small).toBeVisible();
  await page.unroute('**/api/expenses');
  await page.keyboard.press('Escape');
  await form.getByLabel('Betrag in €').waitFor({ state: 'detached' });
  // a file that is no picture is refused at once
  await page.getByRole('button', { name: 'Auslage eintragen' }).click();
  await form.getByLabel('Datei', { exact: true }).setInputFiles({ name: 'x.jpg', mimeType: 'image/jpeg', buffer: Buffer.from('kein Bild') });
  await expect(form.getByRole('alert')).toContainText('lässt sich nicht als Beleg speichern');
  await page.keyboard.press('Escape');
  // one without a receipt, in the month before
  await page.getByRole('button', { name: 'Auslage eintragen' }).click();
  await form.getByLabel('Betrag in €').fill('6');
  const [y, m] = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' }).split('-').map(Number);
  const before = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  await form.getByLabel('Datum').fill(`${before}-15`);
  await form.getByLabel('Was war es?').selectOption({ label: 'Parken und Maut' });
  await form.getByLabel('Wofür?').fill('Parkhaus beim Kunden');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page).toHaveURL(new RegExp(before));
  await expect(page.getByRole('status')).toContainText('6,00 € gespeichert');
  await expect(page.getByTestId('expenses')).toContainText('Beleg fehlt');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await office.goto('/admin/export');
  await office.waitForLoadState('networkidle');
  // only this month's one is looked at first; the page opens on the month that is due
  const now = `${y}-${String(m).padStart(2, '0')}`;
  await office.goto(`/admin/export?m=${now}`);
  await office.waitForLoadState('networkidle');
  const row = office.getByTestId('open-expenses').locator('> li').filter({ hasText: person.name });
  await expect(row.getByRole('checkbox')).toBeChecked();
  await row.locator('summary').click();
  await row.scrollIntoViewIfNeeded();
  await shot(office, 'auslage-buero');
  const [receipt] = await Promise.all([owner.waitForEvent('page'), row.getByRole('link', { name: /Beleg über 24,90/ }).click()]);
  await receipt.waitForLoadState();
  const seen = await receipt.evaluate(() => [document.images[0].naturalWidth, document.images[0].naturalHeight, document.contentType]);
  expect(seen).toEqual([1500, 2000, 'image/jpeg']);
  await receipt.close();
  expect(await office.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await office.getByRole('button', { name: /€ mit dem Lohn/ }).click();
  await expect(office.getByTestId('pay-items')).toContainText('4100 Auslagenersatz');
  // the one without a receipt is not picked by itself, and was paid in cash
  await office.goto(`/admin/export?m=${before}`);
  await office.waitForLoadState('networkidle');
  await expect(row.getByRole('checkbox')).not.toBeChecked();
  await row.getByRole('checkbox').check();
  office.once('dialog', (d) => d.accept());
  await office.getByRole('button', { name: '6,00 € schon ausbezahlt' }).click();
  await expect(office.getByText('als ausbezahlt vermerkt')).toBeVisible();
  await office.getByText(/^Direkt ausbezahlt/).click();
  await expect(office.getByTestId('settled-expenses')).toContainText('Parkhaus beim Kunden');
  await office.getByTestId('settled-expenses').scrollIntoViewIfNeeded();
  await shot(office, 'auslage-bar');

  await page.goto('/app/auslagen');
  await expect(page.getByTestId('expenses')).toContainText('abgerechnet');
  await shot(page, 'auslage-fertig', true);
  await owner.close();
});

test('a business journey is entered on the phone and its days and nights go to payroll', async ({ page, browser }) => {
  const shot = async (p: Page, name: string, full = false) => void (process.env.SHOT && (await p.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: full })));
  const stamp = Date.now() % 1e6;
  const person = await createPerson(browser, `Rita Reisen ${stamp}`, { startDate: '2026-01-01', trackingStart: null });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const office = await owner.newPage();
  await office.goto('/admin/einstellungen#dienstreisen');
  await office.waitForLoadState('networkidle');
  const settings = office.locator('#dienstreisen');
  await settings.getByLabel('Mitarbeiter:innen tragen Dienstreisen für das Taggeld ein').check();
  await expect(settings.getByLabel('Taggeld', { exact: true })).toHaveValue('30,00');
  await settings.getByLabel('Lohnart Taggeld').fill('3100');
  await settings.getByRole('button', { name: 'Speichern' }).click();
  await expect(settings.getByRole('status')).toHaveText('Gespeichert.');
  await settings.getByLabel('Taggeld', { exact: true }).scrollIntoViewIfNeeded();
  await shot(office, 'reise-einstellung', true);

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, person.email);
  await page.getByRole('link', { name: 'Dienstreisen' }).click();
  await page.getByRole('button', { name: 'Dienstreise eintragen' }).click();
  const form = page.getByRole('dialog');
  const [start, end] = [new Date(Date.now() - 3 * 864e5), new Date(Date.now() - 2 * 864e5)].map((d) => d.toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' }));
  await form.getByLabel('Abreise', { exact: true }).fill(start);
  await form.getByLabel('Rückkehr', { exact: true }).fill(end);
  await form.getByLabel('Uhrzeit').first().fill('07:00');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('Tag und Uhrzeit');
  await form.getByLabel('Uhrzeit').last().fill('16:30');
  await form.getByLabel('Ziel').fill('Linz');
  await form.getByLabel('Zweck').fill('Montage bei Kunde Huber');
  await form.getByLabel('Nächte ohne Hotelrechnung').selectOption('1');
  await expect(form.getByTestId('journey-amount')).toContainText('Taggeld: 60,00 €');
  await form.getByLabel(/Bezahlte Essen am/).first().selectOption('1');
  await expect(form.getByTestId('journey-amount')).toContainText('Taggeld: 45,00 €');
  await expect(form.getByTestId('journey-amount')).toContainText('Nächtigungsgeld: 17,00 €');
  await shot(page, 'reise-formular');
  await form.getByLabel('Ziel').scrollIntoViewIfNeeded();
  await shot(page, 'reise-formular-2');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByTestId('journeys')).toContainText('62,00 €');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  // abroad the office enters the amount
  await page.getByRole('button', { name: 'Dienstreise eintragen' }).click();
  const before = new Date(Date.now() - 4 * 864e5).toLocaleDateString('sv-SE', { timeZone: 'Europe/Vienna' });
  await form.getByLabel('Abreise', { exact: true }).fill(before);
  await expect(form.getByLabel('Rückkehr', { exact: true })).toHaveValue(before); // follows as long as it was the same day
  await form.getByLabel('Uhrzeit').first().fill('08:00');
  await form.getByLabel('Uhrzeit').last().fill('19:00');
  await form.getByLabel('Ziel').fill('Bozen');
  await form.getByLabel('Im Ausland').check();
  await form.getByLabel('Land', { exact: true }).fill('Italien');
  await form.getByLabel('Zweck').fill('Messe');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status')).toContainText('gespeichert');

  // both may have ended in another month than this one
  const months = [...new Set([before, end].map((d) => d.slice(0, 7)))];
  for (const m of months) {
    await office.goto(`/admin/export?m=${m}`);
    await office.waitForLoadState('networkidle');
    const row = office.getByTestId('open-journeys').locator('> li').filter({ hasText: person.name });
    if (m === before.slice(0, 7)) {
      await expect(row.getByRole('checkbox')).toBeDisabled();
      await row.getByLabel('Taggeld €').pressSequentially('35,80'); // the field stays there after the first digit
      await expect(row.getByLabel('Taggeld €')).toHaveValue('35,80');
      await expect(row.getByRole('checkbox')).not.toBeChecked();
      await row.getByRole('checkbox').check();
    }
    await expect(row.getByRole('checkbox')).toBeChecked();
    await row.scrollIntoViewIfNeeded();
    await shot(office, 'reise-buero');
    expect(await office.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    // other people of this run may have open ones too
    await office.getByTestId('open-journeys').locator('xpath=..').getByRole('button', { name: /€ übernehmen/ }).click();
    await expect(office.getByTestId('pay-items')).toContainText('3100 Taggeld');
  }
  await page.goto(`/app/dienstreisen?m=${end.slice(0, 7)}`);
  await expect(page.getByTestId('journeys')).toContainText('abgerechnet');
  await shot(page, 'reise-fertig', true);
  await owner.close();
});

test('breaks with times, and the folder for an inspection', async ({ page, browser }) => {
  const p = await createPerson(browser, 'Petra Pause', { gleitzeit: false, startDate: today, trackingStart: null });
  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, p.email);
  await page.goto('/app/woche');
  await page.waitForLoadState('networkidle');
  const add = async (start: string, end: string) => {
    await page.getByRole('button', { name: 'Buchung hinzufügen' }).first().click();
    const form = page.getByRole('dialog');
    await form.getByLabel('Datum').fill(today);
    await form.getByLabel('Beginn').fill(start);
    await form.getByLabel('Ende').fill(end);
    return form;
  };
  const form = await add('00:00', '00:06');
  await form.getByRole('button', { name: 'Uhrzeit der Pause angeben' }).click();
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('Bitte Beginn und Ende der Pause angeben');
  await form.getByLabel('Pause von').fill('00:07');
  await form.getByLabel('Pause bis').fill('00:09');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('alert')).toContainText('liegt nicht zwischen Beginn und Ende');
  await form.getByLabel('Pause von').fill('00:02');
  await form.getByLabel('Pause bis').fill('00:04');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.locator(`[id="${today}"]`)).toContainText('00:02–00:04');

  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const admin = await owner.newPage();
  await admin.goto('/admin/export');
  await admin.getByRole('listitem').filter({ hasText: 'Prüfmappe' }).getByRole('link', { name: 'Öffnen' }).click();
  await admin.waitForURL('**/pruefmappe');
  await admin.waitForLoadState('networkidle');
  await admin.getByText(/^Alle \d+ Personen$/).click();
  await admin.getByRole('checkbox', { name: 'Petra Pause' }).check();
  await expect(admin.getByText('1 Person, 1 Monatsblatt')).toBeVisible();
  await expect(admin.getByRole('checkbox', { name: 'Petra Pause' })).toBeFocused();
  const [file] = await Promise.all([admin.waitForEvent('download'), admin.getByRole('button', { name: 'Prüfmappe herunterladen' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^Pruefmappe_.*\.pdf$/);
  expect(readFileSync(await file.path()).subarray(0, 5).toString()).toBe('%PDF-');
  // the choice survives a reload
  await admin.reload();
  await expect(admin.getByRole('checkbox', { name: 'Petra Pause' })).toBeChecked();
  // a period that is too long, and back: still the same person
  const from = admin.getByLabel('Von');
  const start = await from.inputValue();
  await from.fill(`${Number(start.slice(0, 4)) - 2}-01`);
  await expect(admin.getByRole('status')).toContainText('höchstens 12 Monate');
  await expect(from).toBeFocused();
  await from.fill(start);
  await expect(admin.getByText('1 Person, 1 Monatsblatt')).toBeVisible();
  await expect(admin.getByRole('checkbox', { name: 'Petra Pause' })).toBeChecked();
  await from.fill('');
  await expect(admin.getByRole('status')).toHaveText('Bitte Monat und Jahr angeben.');
  // a month and at once the period that is set already
  await from.fill(`${Number(start.slice(0, 4)) - 1}-12`);
  await admin.getByRole('button', { name: 'Letzte 3 Monate' }).click();
  await expect(from).toHaveValue(start);
  await expect(admin.getByRole('status')).toHaveText('1 Person, 1 Monatsblatt');
  // going back before the answer is there: the choice is that of the page shown
  await admin.getByRole('button', { name: 'Alle Personen' }).click();
  await expect(admin.getByText(/^Alle \d+ Personen$/)).toBeVisible();
  await expect(admin.getByRole('status')).not.toHaveText('Wird geprüft …');
  await admin.route('**/pruefmappe?*', async (r) => {
    await new Promise((done) => setTimeout(done, 1500));
    await r.continue().catch(() => {});
  });
  await admin.getByRole('button', { name: 'Letzte 6 Monate' }).click();
  await expect(admin.getByRole('button', { name: 'Letzte 6 Monate' })).toHaveAttribute('aria-pressed', 'true');
  await admin.getByRole('checkbox', { name: 'Petra Pause' }).click();
  await admin.goBack();
  await expect(admin.getByRole('button', { name: 'Letzte 3 Monate' })).toHaveAttribute('aria-pressed', 'true');
  await expect(admin.getByRole('status')).toContainText('Monatsbl');
  await expect(admin.getByRole('checkbox', { name: 'Petra Pause' })).not.toBeChecked();
  await admin.unroute('**/pruefmappe?*');
  await admin.getByRole('checkbox', { name: 'Petra Pause' }).click();
  await expect(admin.getByRole('status')).toHaveText('1 Person, 1 Monatsblatt');
  await admin.getByRole('button', { name: 'Letzte 12 Monate' }).click();
  await expect(admin.getByRole('button', { name: 'Letzte 12 Monate' })).toHaveAttribute('aria-pressed', 'true');
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await owner.close();
});

test.describe('shared tablet', () => {
  /** A person without an e-mail address and a tablet connected the way an admin does it. */
  async function setUp(browser: Browser, name: string, viewport = { width: 1024, height: 768 }) {
    const owner = await ownerContext(browser);
    const created = await owner.request.post('/api/admin/users', { data: { email: null, name, role: 'employee', personnelNo: null, managerId: null, employment: EMPLOYMENT } });
    expect(created.status(), await created.text()).toBe(201);
    const id = (await created.json()).user.id as string;
    const { pins } = await (await owner.request.post('/api/pins', { data: { userIds: [id] } })).json();
    const { code } = await (await owner.request.post('/api/admin/tablets', { data: { name: `Tablet ${name}` } })).json();
    const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport });
    const page = await ctx.newPage();
    await page.goto('/stempeluhr');
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Code').fill(code);
    await page.getByRole('button', { name: 'Verbinden' }).click();
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible();
    await page.waitForLoadState('networkidle');
    return { owner, ctx, page, id, pin: pins[0].pin as string };
  }
  async function enter(page: Page, name: string, pin: string) {
    await page.getByRole('button', { name, exact: true }).click();
    for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click();
  }
  const done = (page: Page) => page.getByTestId('tablet-done');

  test('a notice is shown after clocking until it is read', async ({ browser }) => {
    const name = `Nora Notiz ${Date.now()}`; // people of one name get no PIN, and a second run starts counting anew
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    for (const title of ['Schlüssel', 'Betriebsausflug']) expect((await owner.request.post('/api/notices', { data: { id: randomUUID(), title, body: 'Bitte im Büro abholen.', to: { kind: 'people', ids: [id] } } })).status()).toBe(201);
    await enter(page, name, pin);
    await page.getByRole('button', { name: 'Einstempeln' }).dblclick(); // the second tap confirms nothing
    const news = page.getByTestId('tablet-news');
    await expect(news.getByRole('status')).toContainText('Eingestempelt um');
    await expect(news).toContainText('Betriebsausflug');
    await news.getByRole('button', { name: 'Gelesen' }).click();
    await expect(news).toContainText('Schlüssel');
    await news.getByRole('button', { name: 'Gelesen' }).click();
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible();
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toContainText('Eingestempelt seit');
    await expect(page.getByTestId('tablet-notice')).toHaveCount(0);
    await ctx.close();
    await owner.close();
  });

  test('admin connects a tablet and hands out PINs, a person clocks in and out', async ({ browser }) => {
    const name = `Tina Tablet ${++seq}`;
    const { owner, ctx, page, pin } = await setUp(browser, name);
    const wrong = pin === '0258' ? '0259' : '0258';
    await enter(page, name, wrong);
    await expect(page.getByRole('alert').filter({ hasText: 'PIN stimmt nicht' })).toBeVisible();
    for (const d of pin) await page.keyboard.press(d);
    await expect(page.getByTestId('tablet-status')).toHaveText('Du bist nicht eingestempelt.');
    await page.getByRole('button', { name: 'Einstempeln' }).click();
    await expect(done(page)).toContainText('Eingestempelt');
    // back to the names by itself
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible({ timeout: 10_000 });
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toContainText('Eingestempelt seit');
    await page.getByRole('button', { name: 'Pause beginnen' }).click();
    await expect(done(page)).toContainText('Pause begonnen');
    await done(page).click();
    await enter(page, name, pin);
    await page.getByRole('button', { name: 'Ausstempeln' }).click();
    await expect(done(page)).toContainText('Ausgestempelt');

    const admin = await owner.newPage();
    await admin.goto('/admin/stempeluhr');
    const row = admin.locator('li').filter({ hasText: `Tablet ${name}` });
    await expect(row).toContainText('verbunden');
    admin.on('dialog', (d) => d.accept());
    await row.getByRole('button', { name: `Tablet ${name} entfernen` }).click();
    await expect(row).toHaveCount(0);
    await done(page).click();
    await enter(page, name, pin);
    await expect(page.getByRole('heading', { name: 'Dieses Tablet verbinden' })).toBeVisible();
    await ctx.close();
    await owner.close();
  });

  test('takes every digit from the moment it says that the PIN was wrong', async ({ browser }) => {
    const name = `Rita Rasch ${++seq}`;
    const { owner, ctx, page, pin } = await setUp(browser, name);
    // types in the very moment the message appears, faster than any hand
    await page.evaluate((digits) => {
      new MutationObserver((_, o) => {
        if (![...document.querySelectorAll('[role=alert]')].some((e) => e.textContent?.includes('PIN stimmt nicht'))) return;
        o.disconnect();
        for (const key of digits) window.dispatchEvent(new KeyboardEvent('keydown', { key }));
      }).observe(document.body, { childList: true, subtree: true });
    }, pin);
    await enter(page, name, pin === '0258' ? '0259' : '0258');
    await expect(page.getByTestId('tablet-status')).toHaveText('Du bist nicht eingestempelt.');
    await ctx.close();
    await owner.close();
  });

  test('a language that loads slowly or not at all changes nothing for the next choice, and a new PIN keeps it', async ({ browser }) => {
    const name = `Emre Tablet ${++seq}`;
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    const languages = page.getByTestId('tablet-languages');
    let held = 0;
    await page.route('**/_next/static/chunks/*.js', async (route) => {
      const response = await route.fetch();
      const body = await response.text();
      if (body.includes('Cine ești?')) return route.abort();
      if (body.includes('Ki vagy?')) (held++, await new Promise((r) => setTimeout(r, 1500)));
      await route.fulfill({ response, body });
    });
    await languages.getByRole('button', { name: 'Magyar' }).click();
    await languages.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
    await page.waitForTimeout(2000);
    expect(held).toBe(1);
    await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
    await languages.getByRole('button', { name: 'Română' }).click();
    await page.waitForTimeout(500);
    await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();

    expect((await owner.request.patch('/api/admin/users', { data: { id, lang: 'tr' } })).status()).toBe(200);
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toHaveText('Mesaiye başlamadın.');
    const { pins } = await (await owner.request.post('/api/pins', { data: { userIds: [id] } })).json();
    await page.getByRole('button', { name: 'Mesaiye başla' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'PIN doğru değil.' })).toBeVisible();
    for (const d of pins[0].pin as string) await page.keyboard.press(d);
    await expect(page.getByTestId('tablet-status')).toHaveText('Mesaiye başlamadın.');
    await page.getByRole('button', { name: 'Tamam', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible();
    await ctx.close();
    await owner.close();
  });

  test('speaks the language chosen on the start screen, then that of the person, then German again', async ({ browser }) => {
    const name = `Aylin Tablet ${++seq}`;
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    const languages = page.getByTestId('tablet-languages');
    await languages.getByRole('button', { name: 'English' }).click();
    await expect(page.getByRole('heading', { name: 'Who are you?' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'en');
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toHaveText('You are not clocked in.'); // no language of their own: the chosen one stays
    await page.getByRole('button', { name: 'Done' }).click();
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible();

    expect((await owner.request.patch('/api/admin/users', { data: { id, lang: 'tr' } })).status()).toBe(200);
    const wrong = pin === '0258' ? '0259' : '0258';
    await enter(page, name, wrong);
    await expect(page.getByRole('alert').filter({ hasText: 'Die PIN stimmt nicht.' })).toBeVisible();
    for (const d of pin) await page.keyboard.press(d);
    await expect(page.getByTestId('tablet-status')).toHaveText('Mesaiye başlamadın.');
    await page.getByRole('button', { name: 'Mesaiye başla' }).click();
    await expect(done(page)).toContainText('Mesai başladı');
    await expect(page.locator('html')).toHaveAttribute('lang', 'tr');
    await done(page).click();
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de-AT');
    await enter(page, name, pin);
    await page.getByRole('button', { name: 'Mesaiyi bitir' }).click();
    await expect(done(page)).toContainText('Mesai bitti');
    await done(page).click();

    // whoever walks away leaves it in German
    await page.clock.install();
    await languages.getByRole('button', { name: 'Magyar' }).click();
    await expect(page.getByRole('heading', { name: 'Ki vagy?' })).toBeVisible();
    await page.clock.runFor(120_000);
    await expect(page.getByRole('heading', { name: 'Wer bist du?' })).toBeVisible();
    await ctx.close();
    await owner.close();
  });

  test('a tap without connection counts once and with its own time', async ({ browser }) => {
    const name = `Nora Netz ${++seq}`;
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toBeVisible();
    // the first request reaches the server, but its answer is lost; the next one does not get out at all
    let sent = 0;
    await page.route('**/api/tablet/clock', async (route) => {
      sent += 1;
      if (sent === 1) await route.fetch();
      return sent <= 2 ? route.abort() : route.continue();
    });
    await page.getByRole('button', { name: 'Einstempeln' }).click();
    await expect(page.getByText('Es wird weiter versucht')).toBeVisible();
    await expect(done(page)).toContainText('Eingestempelt', { timeout: 20_000 });
    expect(sent).toBe(3);
    await done(page).click();
    await page.unroute('**/api/tablet/clock');
    await enter(page, name, pin);
    await page.getByRole('button', { name: 'Ausstempeln' }).click();
    await expect(done(page)).toContainText('Ausgestempelt');
    const { entries } = await (await owner.request.get(`/api/entries?from=${today}&to=${today}&userId=${id}`)).json();
    expect(entries).toHaveLength(1);
    await ctx.close();
    await owner.close();
  });

  test('whoever stops waiting for the connection reads that the tap is not confirmed', async ({ browser }) => {
    const name = `Ute Ungeduld ${++seq}`;
    const { owner, ctx, page, pin } = await setUp(browser, name);
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toBeVisible();
    await page.route('**/api/tablet/clock', async (route) => {
      await new Promise((r) => setTimeout(r, 1500));
      return route.abort();
    });
    await page.getByRole('button', { name: 'Einstempeln' }).click();
    await expect(page.getByRole('button', { name: 'Fertig' })).toBeDisabled();
    await page.getByRole('button', { name: 'Abbrechen' }).click();
    await expect(page.getByTestId('tablet-unsure')).toContainText(/„Eingestempelt“ um \d\d:\d\d ist nicht bestätigt/);
    await page.getByRole('button', { name: 'Verstanden' }).click();
    await page.unroute('**/api/tablet/clock');
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-status')).toHaveText('Du bist nicht eingestempelt.');
    await ctx.close();
    await owner.close();
  });

  test('runs on older tablets with a wrong clock, and Escape opens nobody else’s page', async ({ browser }) => {
    const name = `Alma Alt ${++seq}`;
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    await page.addInitScript(() => {
      delete (AbortSignal as { timeout?: unknown }).timeout;
      const real = Date.now;
      Date.now = () => real() - 3 * 3600_000;
    });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.route('**/api/tablet/clock', async (route) => {
      await new Promise((r) => setTimeout(r, 1000));
      return route.continue();
    });
    await page.getByRole('button', { name, exact: true }).click();
    await page.keyboard.type(pin);
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('tablet-status')).toBeVisible();
    await page.getByRole('button', { name: 'Einstempeln' }).click();
    await expect(done(page)).toContainText('Eingestempelt');
    await done(page).click();
    await enter(page, name, pin);
    await page.getByRole('button', { name: 'Ausstempeln' }).click();
    await expect(done(page)).toContainText('Ausgestempelt');
    const { entries } = await (await owner.request.get(`/api/entries?from=${today}&to=${today}&userId=${id}`)).json();
    expect(Math.abs(Date.now() - new Date(entries[0].start_at).getTime())).toBeLessThan(60_000);
    await ctx.close();
    await owner.close();
  });

  test('a person reports a forgotten end, the manager takes it over', async ({ browser }) => {
    const name = `Zita Zeit ${++seq}`;
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    const day = localDate(new Date(Date.now() - 86_400_000));
    expect((await owner.request.post('/api/entries', { data: { userId: id, date: day, start: '08:00', end: '09:00', breakMinutes: 0 } })).ok()).toBeTruthy();
    await enter(page, name, pin);
    await page.getByTestId('tablet-open-times').click();
    const times = page.getByTestId('tablet-times');
    const items = page.getByTestId('tablet-times-item');
    await times.getByRole('button', { name: 'Tag davor' }).click();
    await times.getByRole('button', { name: /08:00 – 09:00/ }).click();
    await times.getByRole('button', { name: 'An die Führungskraft senden' }).click();
    await expect(times.getByRole('alert')).toContainText('zuerst etwas ändern');
    await times.getByLabel('Ende').fill('16:30');
    await times.getByLabel('Pause (min)').fill('30');
    await times.getByRole('button', { name: 'An die Führungskraft senden' }).click();
    await expect(times.getByRole('alert')).toContainText('Grund antippen');
    await times.getByRole('button', { name: 'Ausstempeln vergessen' }).click();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/times.png`, fullPage: true });
    await times.getByRole('button', { name: 'An die Führungskraft senden' }).click();
    await expect(times.getByRole('status')).toContainText('Deine Führungskraft entscheidet');
    await expect(items).toContainText('08:00 – 16:30 statt 08:00 – 09:00');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/times-sent.png`, fullPage: true });
    const admin = await owner.newPage();
    await admin.goto('/admin/freigaben');
    const row = admin.getByTestId('correction').filter({ hasText: name });
    await expect(row).toContainText('Ausstempeln vergessen');
    await admin.waitForLoadState('networkidle');
    if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/times-admin.png` });
    await row.getByRole('button', { name: /Prüfen|Übernehmen/ }).first().click();
    await admin.getByRole('button', { name: /übernehmen/i }).last().click();
    await expect(row).toHaveCount(0);
    await times.getByRole('button', { name: 'Zur Stempeluhr' }).click();
    await page.getByRole('button', { name: 'Fertig' }).click();
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-open-times')).toContainText('Neue Entscheidung');
    await expect(page.getByText('08:00 – 16:30')).toBeVisible();
    await ctx.close();
    await owner.close();
  });

  test('a person asks for days off, sees the decision and withdraws a request', async ({ browser }) => {
    const name = `Uwe Urlaub ${++seq}`;
    const { owner, ctx, page, id, pin } = await setUp(browser, name);
    const day = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
    await enter(page, name, pin);
    await page.getByTestId('tablet-open-leave').click();
    const leave = page.getByTestId('tablet-leave');
    const items = page.getByTestId('tablet-leave-item');
    await expect(leave.getByTestId('tablet-left')).toContainText('Urlaub offen');
    await leave.getByLabel('Von').fill(day(20));
    await expect(leave.getByLabel('Bis')).toHaveValue(day(20));
    await leave.getByLabel('Bis').fill(day(26));
    await leave.getByRole('button', { name: 'Beantragen' }).click();
    await expect(leave.getByRole('status')).toContainText('Antrag gesendet');
    await expect(items).toHaveCount(1);
    const { absences } = await (await owner.request.get(`/api/absences?userId=${id}&from=${day(0)}&to=${day(60)}`)).json();
    const no = await owner.request.patch(`/api/absences/${absences[0].id}`, { data: { status: 'rejected', reason: 'Inventur' } });
    expect(no.status(), await no.text()).toBe(200);
    // decided meanwhile: the tablet says so and shows the reason
    await items.getByRole('button', { name: 'Zurückziehen' }).click();
    await items.getByRole('button', { name: 'Antrag zurückziehen?' }).click();
    await expect(leave.getByRole('alert')).toContainText('schon entschieden');
    await expect(items).toContainText('Grund: Inventur');
    await leave.getByRole('button', { name: 'Zeitausgleich' }).click();
    await expect(leave.getByTestId('tablet-left')).toContainText('Zeitkonto');
    await leave.getByLabel('Von').fill(day(30));
    await leave.getByLabel('Nur ein halber Tag').check();
    await leave.getByRole('button', { name: 'Beantragen' }).click();
    await expect(items).toHaveCount(2);
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/leave.png`, fullPage: true });
    await items.filter({ hasText: 'halber Tag' }).getByRole('button', { name: 'Zurückziehen' }).dblclick(); // the second tap confirms nothing
    await expect(items).toHaveCount(2);
    await items.getByRole('button', { name: 'Antrag zurückziehen?' }).click();
    await expect(leave.getByRole('status')).toContainText('Antrag zurückgezogen');
    await expect(items).toHaveCount(1);
    // some hours of a day, in words that can be read as hours
    await leave.getByLabel('Von').fill(day(33));
    await leave.getByLabel('Nur Stunden').fill('bald');
    await leave.getByRole('button', { name: 'Beantragen' }).click();
    await expect(leave.getByRole('alert')).toContainText('2 oder 1:30');
    await leave.getByLabel('Nur Stunden').fill('1:30');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/leave-hours.png`, fullPage: true });
    await leave.getByRole('button', { name: 'Beantragen' }).click();
    await expect(items.filter({ hasText: '1:30 h' })).toHaveCount(1);
    await leave.getByRole('button', { name: 'Zur Stempeluhr' }).click();
    await page.getByRole('button', { name: 'Fertig' }).click();
    await enter(page, name, pin);
    await expect(page.getByTestId('tablet-open-leave')).toContainText('Neue Entscheidung');
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/own.png`, fullPage: true });
    await ctx.close();
    await owner.close();
  });

  for (const viewport of [{ width: 360, height: 640 }, { width: 800, height: 1280 }, { width: 1024, height: 600 }])
    test(`fits a screen of ${viewport.width} × ${viewport.height}`, async ({ browser }) => {
      const name = `Aleksandra Wiśniewska-Hohenberger ${++seq}`;
      const { owner, ctx, page, pin } = await setUp(browser, name, viewport);
      const fits = async () => {
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
        for (const box of await page.getByRole('button').evaluateAll((list) => list.map((e) => e.getBoundingClientRect().height))) expect(box).toBeGreaterThanOrEqual(48);
      };
      await fits();
      await page.getByRole('button', { name, exact: true }).click();
      await fits();
      await page.getByRole('button', { name: '0', exact: true }).scrollIntoViewIfNeeded();
      for (const d of pin) await page.getByRole('button', { name: d, exact: true }).click();
      await expect(page.getByTestId('tablet-status')).toBeVisible();
      await fits();
      await page.getByTestId('tablet-open-leave').click();
      const leave = page.getByTestId('tablet-leave');
      await leave.getByLabel('Von').fill(localDate(new Date(Date.now() + 20 * 86_400_000)));
      await leave.getByRole('button', { name: 'Beantragen' }).click();
      await expect(page.getByTestId('tablet-leave-item')).toHaveCount(1);
      await fits();
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/fit-${viewport.width}.png`, fullPage: true });
      await leave.getByRole('button', { name: 'Zur Stempeluhr' }).click();
      await page.getByTestId('tablet-open-times').click();
      await page.getByRole('button', { name: 'Eine Zeit fehlt' }).click();
      await page.getByRole('button', { name: 'Anderer Grund' }).click();
      await fits();
      if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/fit-times-${viewport.width}.png`, fullPage: true });
      await ctx.close();
      await owner.close();
    });
});

test.describe('places of work', () => {
  test('admin names a place, a person clocks in there and finds it in the week', async ({ browser }) => {
    const name = `Halle ${process.pid}-${++seq}`;
    const person = await createPerson(browser, 'Olga Ort');
    const owner = await ownerContext(browser);
    const admin = await owner.newPage();
    await admin.goto('/admin/einstellungen');
    await admin.waitForLoadState('networkidle');
    await admin.getByRole('button', { name: 'Ort hinzufügen' }).click();
    await admin.getByLabel(/^Eigener Ort/).last().fill(name);
    await admin.getByRole('button', { name: 'Arbeitsorte speichern' }).click();
    await expect(admin.getByText('Arbeitsorte gespeichert.')).toBeVisible();

    const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 360, height: 740 } });
    const page = await ctx.newPage();
    await login(page, person.email);
    await page.waitForLoadState('networkidle');
    const place = page.getByLabel('Arbeitsort'); // a list as soon as the buttons would not fit
    if (await place.count()) await place.selectOption({ label: name });
    else await page.getByRole('button', { name }).click();
    await page.getByTestId('timer-start').click();
    await expect(page.getByTestId('timer-stop')).toBeVisible();
    const timer = await (await page.request.get('/api/timer')).json();
    expect(timer.location).toBe(`site:${name}`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    await page.request.post('/api/timer', { data: { action: 'discard' } });

    await page.request.post('/api/entries', { data: { date: today, start: '00:00', end: '00:01', breakMinutes: 0, location: `site:${name}` } });
    await page.goto('/app/woche');
    await expect(page.getByText(name)).toBeVisible();
    // the next booking starts with the same place
    await page.goto('/app');
    await page.waitForLoadState('networkidle');
    if (await place.count()) await expect(place).toHaveValue(`site:${name}`);
    else await expect(page.getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');

    await admin.getByRole('button', { name: `${name} entfernen` }).click();
    await admin.getByRole('button', { name: 'Arbeitsorte speichern' }).click();
    await expect(admin.getByText('Arbeitsorte gespeichert.')).toBeVisible();
    await page.goto('/app/woche');
    await expect(page.getByText(name)).toBeVisible();
    await ctx.close();
    await owner.close();
  });

  test('a page opened before a place was renamed or removed shows what is really booked', async ({ browser }) => {
    const [before, after] = [`Alt ${process.pid}-${++seq}`, `Neu ${process.pid}-${seq}`];
    const person = await createPerson(browser, 'Vera Veraltet');
    const owner = await ownerContext(browser);
    const admin = await owner.newPage();
    const open = async () => {
      await admin.goto('/admin/einstellungen');
      await admin.waitForLoadState('networkidle');
    };
    const save = async () => {
      await admin.getByRole('button', { name: 'Arbeitsorte speichern' }).click();
      await expect(admin.getByText('Arbeitsorte gespeichert.')).toBeVisible();
    };
    await open();
    await admin.getByRole('button', { name: 'Ort hinzufügen' }).click();
    const field = admin.getByLabel(/^Eigener Ort/).last();
    await field.fill(before);
    await save();

    const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    await login(page, person.email);
    await page.waitForLoadState('networkidle');
    const list = page.getByLabel('Arbeitsort');
    const pick = async (name: string) => ((await list.count()) ? list.selectOption({ label: name }) : page.getByRole('button', { name }).click());
    const chosen = async (name: string) => ((await list.count()) ? expect(list.locator('option:checked')).toHaveText(name) : expect(page.locator('button[aria-pressed="true"]').filter({ hasText: name })).toBeVisible());
    await pick(before);

    await field.fill('');
    await admin.getByRole('button', { name: 'Arbeitsorte speichern' }).click();
    await expect(admin.getByText(`Bitte „${before}“ einen Namen geben oder den Ort entfernen.`)).toBeVisible();
    await field.fill(after);
    await save();
    await page.getByTestId('timer-start').click();
    await expect(page.getByText(`Gebucht wird „${after}“`)).toBeVisible();
    // the page loads the new list after the start; until then it may show buttons or a list
    await expect(page.getByRole('button', { name: before }).or(page.locator('option', { hasText: before }))).toHaveCount(0);
    await chosen(after);

    await pick('Büro');
    await expect.poll(async () => (await (await page.request.get('/api/timer')).json()).location).toBe('office');
    await admin.getByRole('button', { name: `${after} entfernen` }).click();
    await save();
    await pick(after);
    await expect(page.getByText(`Den Arbeitsort „${after}“ gibt es nicht mehr. Bitte einen anderen wählen.`)).toBeVisible();
    await chosen('Büro');
    await page.getByRole('link', { name: 'Woche' }).first().click();
    await expect(page.getByTestId('queue-failed')).toContainText('Die Arbeitszeit ist davon nicht betroffen.');
    await page.request.post('/api/timer', { data: { action: 'discard' } });
    await ctx.close();
    await owner.close();
  });

  test('somebody who leaves: open vacation and time account for the last payslip', async ({ browser }) => {
    const person = await createPerson(browser, 'Gerda Geht');
    const owner = await ownerContext(browser);
    const page = await owner.newPage();
    await page.setViewportSize({ width: 390, height: 844 });
    const now = new Date();
    const first = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`;
    await page.goto(`/admin/mitarbeiter/${person.id}?tab=stammdaten`);
    await page.waitForLoadState('networkidle');
    await page.getByLabel('Austritt (optional)').fill('2001-01-01');
    await page.getByRole('button', { name: 'Speichern' }).last().click();
    await expect(page.getByText('Der Austritt liegt vor dem Eintritt')).toBeVisible();
    // the field stays for people who record no time
    await page.getByLabel(/Erfasst Arbeitszeit/).uncheck();
    await expect(page.getByLabel('Austritt (optional)')).toHaveCount(1);
    await page.getByLabel(/Erfasst Arbeitszeit/).check();
    await page.getByLabel('Austritt (optional)').fill(first);
    await page.getByRole('button', { name: 'Speichern' }).last().click();
    await expect(page.getByText(/^Gespeichert/).first()).toBeVisible();
    const card = page.getByTestId('leaving');
    for (const url of [`/admin/mitarbeiter/${person.id}?tab=urlaub`, `/admin/mitarbeiter/${person.id}?m=${first.slice(0, 7)}`]) {
      await page.goto(url);
      await expect(page.getByRole('heading', { name: /^Austritt am / })).toBeVisible();
      await expect(card).toContainText('Offener Urlaub');
      await expect(card).toContainText('Vorläufig');
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
    }
    await page.goto(`/admin/export?m=${first.slice(0, 7)}`);
    await expect(page.getByText('Gerda Geht, letzter Arbeitstag')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

    await page.goto('/admin/einstellungen');
    await page.waitForLoadState('networkidle');
    const rule = page.getByLabel('Urlaub im Eintrittsjahr');
    await rule.selectOption('months');
    await page.getByRole('button', { name: 'Regeln speichern' }).click();
    await expect(page.getByText('Gespeichert.')).toBeVisible();
    await page.reload();
    await expect(rule).toHaveValue('months');
    await owner.request.patch('/api/admin/org', { data: { rules: { firstYearVacation: 'full' } } });
    await owner.close();
  });
});

test('somebody without an e-mail address: the office enters the open days instead of sending a reminder', async ({ browser }) => {
  const name = `Tina Tablet ${Date.now() % 100_000}`;
  const owner = await ownerContext(browser);
  const today = new Date();
  const last = localDate(new Date(today.getFullYear(), today.getMonth(), 0, 12)); // last day of the month before
  const res = await owner.request.post('/api/admin/users', { data: { email: null, name, role: 'employee', personnelNo: null, managerId: null, sendInvite: false, sendOnboarding: false, employment: { ...EMPLOYMENT, workDays: [1, 2, 3, 4, 5, 6, 7], startDate: `${last.slice(0, 8)}11`, trackingStart: `${last.slice(0, 8)}11` } } });
  expect(res.status(), await res.text()).toBe(201);
  const page = await owner.newPage();
  await page.goto(`/admin?m=${last.slice(0, 7)}`);
  const row = page.getByTestId('to-clear').locator('li').filter({ hasText: name });
  await expect(row.getByRole('button', { name: 'Erinnern' })).toHaveCount(0);
  await row.getByRole('link', { name: `Zeiten von ${name} eintragen` }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Beginn').first().fill('08:00');
  await sheet.getByLabel('Ende').first().fill('12:00');
  await sheet.getByRole('button', { name: 'In alle Tage übernehmen' }).click();
  await sheet.getByRole('button', { name: /^\d+ Tage eintragen$/ }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page).not.toHaveURL(/eintragen=1/); // it opens once, not again after a reload
  await owner.request.patch('/api/admin/users', { data: { id: (await res.json()).user.id, active: false } });
  await owner.close();
});

test('the file for the payroll program gets the columns that program wants', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  const me = (await (await owner.request.get('/api/auth/switch')).json()).account;
  await owner.request.put('/api/export/format', { data: { format: null, firms: [{ account: me, client: '' }] } });
  await page.goto('/admin/export');
  await page.getByRole('link', { name: 'Importdatei einrichten' }).click();
  await expect(page).toHaveURL(/importdatei/);
  await page.waitForLoadState('networkidle');
  const preview = page.getByTestId('file-preview');
  await expect(preview).toContainText('Personalnummer;Lohnart;Menge;Monat');
  // what was tried on the public page in this browser is one click away
  await page.evaluate(() => localStorage.setItem('zt:lohnformat', JSON.stringify({ format: { columns: [{ key: 'pn' }, { key: 'code' }, { key: 'qty' }], separator: '|', decimal: '.', header: false, charset: 'utf-8', without: ['balanceEnd', 'premium', 'sick'] }, codes: { normal: '0815', premium: '7', sick: '0815' } })));
  await page.reload();
  await page.getByTestId('tried-format').getByRole('button', { name: 'Übernehmen' }).click();
  // no headings any more; whose line comes first depends on who was there in the month before
  await expect(preview).toContainText(/^\s*[^|]*\|\d+\|-?\d+\.\d\d/);
  await expect(preview).toContainText(/\|0815\|\d+\.\d\d/);
  await expect(page.getByTestId('tried-format')).toHaveCount(0);
  await expect(page.getByTestId('adopted-format')).toContainText('noch nicht gespeichert');
  await expect(page.getByLabel('Nummer für Krankenstand')).toHaveValue('2100'); // left out there
  await page.getByLabel('Nummer für Urlaub').fill('0815');
  await expect(page.getByTestId('same-number')).toContainText('Nummer 0815 steht mehrfach: Normalstunden, Urlaub.');
  await page.evaluate(() => localStorage.removeItem('zt:lohnformat'));
  await page.reload();
  await page.getByRole('button', { name: 'Mit Klientennummer' }).click();
  await page.getByLabel('Trennzeichen').selectOption('Beistrich');
  await page.getByLabel('Kommazahlen').selectOption('6.50');
  await page.getByRole('button', { name: 'Spalte 1 nach unten' }).click();
  await expect(preview).toContainText('Personalnummer,Klientennummer,Lohnart,Menge,Monat,Jahr');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Bitte die Klientennummer angeben' })).toBeVisible();
  await page.getByLabel('Nummer der Firma im Lohnprogramm').fill('4711');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await page.getByRole('status').filter({ hasText: 'Gespeichert' }).getByRole('link', { name: 'Zum Export' }).click();
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByTestId('program-file').getByRole('link', { name: 'CSV' }).click()]);
  const text = readFileSync(await file.path()).toString('latin1');
  expect(text).toMatch(/^Personalnummer,Klientennummer,Lohnart,Menge,Monat,Jahr\r\n/);
  expect(text).toMatch(/^SF-\d+,4711,\d+,\d+\.\d\d,\d+,\d{4}\r$/m);
  await page.getByTestId('program-file').getByRole('link', { name: 'ändern' }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Nicht mehr verwenden' }).click();
  await expect(page.getByRole('link', { name: 'Importdatei einrichten' })).toBeVisible();
  await owner.close();
});

test('several companies: the tax adviser fetches what is ready, marks it and changes the company', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.79.${process.pid % 250}.7` }, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await page.goto('/login');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('E-Mail-Adresse').fill('lohn@steuerberatung-demo.at');
  await page.getByRole('button', { name: 'Code anfordern' }).click();
  await page.getByLabel('6-stelliger Code').fill((await page.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0]);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await page.getByRole('button', { name: 'Alle Firmen im Überblick' }).click();
  await expect(page).toHaveURL(/\/firmen/);
  const firm = (name: string) => page.getByTestId('firm').filter({ hasText: name });
  await expect(page.locator('section').filter({ hasText: 'Fertig zum Abholen (1)' })).toContainText('Café Lindner');
  await expect(firm('Café Lindner')).toContainText('2 von 2 Personen freigegeben');
  await expect(page.locator('section').filter({ hasText: 'Noch nicht vollständig freigegeben' })).toContainText('STEINERfood');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: '1 Firma laden (ZIP)' }).click()]);
  expect(file.suggestedFilename()).toMatch(/^Lohnverrechnung_\d{4}-\d{2}\.zip$/);
  expect(readFileSync(await file.path()).subarray(0, 2).toString()).toBe('PK');
  await page.getByRole('button', { name: 'Als übernommen markieren' }).click();
  await expect(page.getByText('2 Monate als übernommen markiert.')).toBeVisible();
  await expect(page.locator('section').filter({ hasText: 'Schon übernommen (1)' })).toContainText('Café Lindner');

  // a second window still shows the first company while this one changes to the other
  const old = await ctx.newPage();
  await old.goto('/admin/export');
  const [from, to] = (await old.getByText('STEINERfood').count()) ? ['STEINERfood GmbH', 'Café Lindner'] : ['Café Lindner', 'STEINERfood GmbH'];
  await page.getByRole('button', { name: `${to} öffnen` }).click();
  await expect(page).toHaveURL(/\/admin\/export\?m=/);
  await expect(old.getByRole('alertdialog')).toContainText(`Du bist jetzt bei ${to} angemeldet`);
  await expect(old.getByRole('alertdialog')).toContainText(from);
  // nothing behind the message can be reached with the keyboard
  await old.keyboard.press('Tab');
  await old.keyboard.press('Tab');
  await old.keyboard.press('Escape');
  await old.keyboard.press('Escape');
  await expect(old.getByRole('alertdialog')).toBeVisible();
  expect(await old.evaluate(() => !!document.activeElement?.closest('dialog') || document.activeElement === document.body)).toBe(true);
  await old.getByRole('button', { name: 'Neu laden' }).click();
  await expect(old.getByRole('alertdialog')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mehr' }).click();
  await page.getByRole('link', { name: 'Meine Firmen' }).click();
  await expect(firm(to)).toContainText('hier angemeldet');
  await ctx.close();
});

test('somebody drops out: the manager asks the team, and who agrees has the shift', async ({ browser, page, context }) => {
  const day = localDate(new Date(Date.now() + 2 * 86_400_000));
  const weekday = ['Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag', 'Sonntag'][(new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7];
  const away = await createPerson(browser, 'Karla Krank');
  const free = await createPerson(browser, 'Eli Einspringer');
  const owner = await ownerContext(browser);
  const plan = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: away.id, date: day, start: '10:00', end: '14:00', breakMinutes: 0, note: 'Mittagsdienst' } } });
  expect(plan.status(), await plan.text()).toBe(200);
  const later = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: away.id, date: day, start: '15:00', end: '17:00', breakMinutes: 0 } } });
  expect(later.status()).toBe(200);

  // the person who will stand in would like to work on that day of the week
  await login(page, free.email);
  await page.goto('/app/abwesenheiten');
  await page.getByRole('link', { name: 'Verfügbarkeit' }).click();
  await page.getByLabel('Was').selectOption('yes');
  await page.getByLabel('Wochentag').selectOption(weekday);
  await page.getByRole('button', { name: 'Eintragen' }).click();
  await expect(page.getByTestId('availability-list')).toContainText(`jeden ${weekday}`);

  const sick = await owner.request.post('/api/absences', { data: { userId: away.id, dateFrom: day, dateTo: day, type: 'sick' } });
  expect(sick.status(), await sick.text()).toBe(201);
  const admin = await owner.newPage();
  await admin.goto('/admin');
  const unfilled = (time: string) => admin.getByTestId('unfilled').locator('li', { hasText: 'Karla Krank' }).filter({ hasText: time });
  await unfilled('10:00').getByRole('link', { name: 'Ersatz finden' }).click();
  const row = admin.getByTestId('candidate').filter({ hasText: 'Eli Einspringer' });
  await expect(row).toContainText('arbeitet gern');
  await row.getByRole('checkbox').check();
  await admin.getByRole('button', { name: '1 Person fragen' }).click();
  await expect(admin.getByRole('dialog').getByRole('status')).toContainText('Gefragt: Eli Einspringer');
  await expect(row).toContainText('gefragt');
  expect(await admin.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await page.goto('/app');
  const offer = page.getByTestId('shift-offer');
  await expect(offer).toContainText('10:00–14:00');
  await offer.getByRole('button', { name: 'Ja, ich übernehme' }).click();
  await expect(offer).toContainText('Du übernimmst diese Schicht');
  await page.goto(`/app/woche?d=${day}`);
  await expect(page.getByTestId('plan-line')).toContainText('10:00 – 14:00');

  // the other shift is given away directly; what happened stays readable after the window has closed
  await admin.goto('/admin');
  await expect(unfilled('10:00')).toHaveCount(0);
  await unfilled('15:00').getByRole('link', { name: 'Ersatz finden' }).click();
  await admin.getByRole('button', { name: 'Eli Einspringer einteilen' }).click();
  await expect(admin.getByRole('dialog')).toHaveCount(0);
  await expect(admin).not.toHaveURL(/ersatz=/);
  await expect(admin.getByText('Eli Einspringer übernimmt die Schicht. Sie bleibt ein Entwurf')).toBeVisible();
  await admin.goto('/admin');
  await expect(admin.locator('main')).not.toContainText('Karla Krank (Krankenstand)');
  await context.close();
  await owner.close();
});

test('nobody of the own team is free: the manager asks in another one and sees who comes', async ({ browser, page, context }) => {
  const mark = `${process.pid}-${++seq}`;
  const day = localDate(new Date(Date.now() + 3 * 86_400_000));
  const [lead, away, other, free] = [await createPerson(browser, `Moni ${mark}`), await createPerson(browser, `Karla ${mark}`), await createPerson(browser, `Otto ${mark}`), await createPerson(browser, `Eli ${mark}`)];
  const owner = await ownerContext(browser);
  for (const data of [{ id: lead.id, role: 'manager' }, { id: other.id, role: 'manager' }, { id: away.id, managerId: lead.id }, { id: free.id, managerId: other.id }]) expect((await owner.request.patch('/api/admin/users', { data })).status()).toBe(200);
  const made = await owner.request.post('/api/admin/departments', { data: { name: `Filiale ${mark}`, costCenter: null, weeklyBudget: null, add: [away.id] } });
  expect(made.ok(), await made.text()).toBe(true);
  // the shop is a place of its own and belongs to the department
  const settings = await owner.newPage();
  await settings.goto('/admin/einstellungen');
  await settings.waitForLoadState('networkidle');
  await settings.getByRole('button', { name: 'Ort hinzufügen' }).click();
  await settings.getByLabel(/^Eigener Ort/).last().fill(`Laden ${mark}`);
  await settings.getByLabel(`Abteilung von Laden ${mark}`).selectOption({ label: `Filiale ${mark}` });
  await settings.getByRole('button', { name: 'Arbeitsorte speichern' }).click();
  await expect(settings.getByText('Arbeitsorte gespeichert.')).toBeVisible();
  await settings.reload();
  await expect(settings.getByLabel(`Abteilung von Laden ${mark}`).locator('option:checked')).toHaveText(`Filiale ${mark}`);
  expect(await settings.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  const plan = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: away.id, date: day, start: '10:00', end: '14:00', breakMinutes: 0, location: `site:Laden ${mark}` } } });
  expect(plan.status(), await plan.text()).toBe(200);
  const shift = (await plan.json()).shift.id as string;
  // only people who are in a plan are offered
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: free.id, date: day, start: '15:00', end: '17:00', breakMinutes: 0, location: 'office' } } })).status()).toBe(200);
  expect((await owner.request.post('/api/absences', { data: { userId: away.id, dateFrom: day, dateTo: day, type: 'sick' } })).status()).toBe(201);

  const boss = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 390, height: 844 } });
  const moni = await boss.newPage();
  await login(moni, lead.email);
  await moni.goto(`/admin/dienstplan?w=${weekStart(day)}&ersatz=${shift}`);
  await moni.getByRole('button', { name: 'Auch in anderen Teams suchen' }).click();
  const row = moni.getByTestId('other-candidate').filter({ hasText: `Eli ${mark}` });
  await expect(row).toContainText(`Team von Otto ${mark}`);
  await expect(row.getByRole('button')).toHaveCount(0);
  await row.getByRole('checkbox').check();
  await moni.getByRole('button', { name: '1 Person fragen' }).click();
  await expect(moni.getByRole('dialog').getByRole('status')).toContainText(`Gefragt: Eli ${mark}`);
  expect(await moni.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  await login(page, free.email);
  await page.goto('/app');
  await page.getByTestId('shift-offer').getByRole('button', { name: 'Ja, ich übernehme' }).click();
  await expect(page.getByTestId('shift-offer')).toContainText('Du übernimmst diese Schicht');

  await moni.setViewportSize({ width: 1280, height: 900 });
  await moni.goto(`/admin/dienstplan?w=${weekStart(day)}`);
  await expect(moni.getByTestId('guests')).toContainText(`Eli ${mark}`);
  await expect(moni.getByTestId('guests')).toContainText('10:00–14:00');

  // whoever plans everybody sees the hours of the department, and next to them what the person works in all
  await settings.setViewportSize({ width: 1280, height: 900 });
  await settings.goto(`/admin/dienstplan?w=${weekStart(day)}`);
  await settings.getByRole('navigation', { name: 'Abteilung' }).getByRole('link', { name: `Filiale ${mark}` }).click();
  await expect(settings).toHaveURL(/abt=/);
  const hours = settings.locator('tr', { has: settings.getByRole('button', { name: `Eli ${mark}`, exact: true }) }).locator('td').last();
  await expect(hours).toContainText('4:00 h');
  await expect(hours).toContainText('insgesamt 6:00 h');
  await context.close();
  await boss.close();
  await owner.close();
});

test('departments: a budget for one, and the costs of the week against it', async ({ browser }) => {
  const p = await createPerson(browser, 'Kosta Küche', { hourlyCost: 25 });
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  const next = localDate(new Date(Date.now() + 7 * 86_400_000));
  const plan = await ctx.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date: next, start: '08:00', end: '16:00', breakMinutes: 0 } } });
  expect(plan.status(), await plan.text()).toBe(200);
  const name = `Küche ${Date.now()}`;
  await page.goto(`/admin/kosten?w=${next}`);
  await page.getByRole('button', { name: 'Abteilung anlegen' }).click();
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Wochenbudget (EUR)').fill('viel');
  await page.getByRole('checkbox', { name: 'Kosta Küche' }).check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Betrag in Euro' })).toBeVisible();
  await page.getByLabel('Wochenbudget (EUR)').fill('1.000,00');
  await page.getByRole('button', { name: 'Speichern' }).click();
  const row = page.getByTestId('cost-row').filter({ hasText: name });
  await expect(row).toContainText('€ 200');
  await expect(row).toContainText('20 % von € 1.000 Budget, € 800 frei');
  await row.getByText('1 Person').click();
  await expect(row.getByRole('row', { name: /Kosta Küche/ })).toContainText('8:00 h');
  // what work at this time costs on top, entered where payroll gets its hours from
  await page.getByRole('link', { name: 'Zuschläge für Nacht, Sonntag und Feiertag einrechnen' }).click();
  const rules = page.getByRole('dialog', { name: 'Zulagen aus den Zeiten' });
  await rules.getByLabel('Name der Zulage').fill(`Mittag ${name}`);
  await rules.getByLabel('Für jeden Tag mit').selectOption('hours');
  await rules.getByLabel('Von').fill('12:00');
  await rules.getByLabel('Bis', { exact: true }).fill('16:00');
  await rules.getByLabel('Für wen').selectOption({ label: `Nur ${name}` });
  await rules.getByLabel('Zuschlag in % (optional)').fill('viel');
  await rules.getByRole('button', { name: 'Speichern' }).click();
  await expect(rules.getByRole('alert')).toContainText('in Prozent');
  await rules.getByLabel('Zuschlag in % (optional)').fill('50');
  await rules.getByRole('button', { name: 'Speichern' }).click();
  await expect(rules.getByTestId('allowance-rules')).toContainText('50 % in den Kosten');
  await page.goto(`/admin/kosten?w=${next}`);
  await expect(row).toContainText('€ 250');
  await expect(page.getByTestId('surcharges')).toContainText(`Mittag ${name}`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/kosten-zuschlag.png`, fullPage: true });
  await page.goto(`/admin/dienstplan?w=${next}`);
  await page.getByRole('navigation', { name: 'Abteilung' }).getByRole('link', { name }).click();
  await expect(page.getByTestId('labor-cost')).toHaveText('€ 250');
  await page.goto('/admin/export?zulagen=1');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zuschlag-regel.png` });
  page.once('dialog', (d) => d.accept());
  await rules.getByRole('button', { name: `Mittag ${name} löschen` }).click();
  await expect(rules.getByText(`Mittag ${name}`)).toHaveCount(0);
  await page.goto(`/admin/kosten?w=${next}`);
  await expect(row).toContainText('€ 200');
  // less budget than planned
  await row.getByRole('button', { name: `${name} bearbeiten` }).click();
  await expect(page.getByLabel('Wochenbudget (EUR)')).toHaveValue('1000');
  await page.getByLabel('Wochenbudget (EUR)').fill('150');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(row).toContainText('€ 50 darüber');
  // opened again at once it holds what was just saved, and sends only what is new
  await row.getByRole('button', { name: `${name} bearbeiten` }).click();
  await expect(page.getByLabel('Wochenbudget (EUR)')).toHaveValue('150');
  await expect(page.getByRole('checkbox', { name: 'Kosta Küche' })).toBeChecked();
  await page.getByLabel('Kostenstelle').fill('KST-7');
  const sent = page.waitForRequest((r) => r.url().endsWith('/api/admin/departments'));
  await page.getByRole('button', { name: 'Speichern' }).click();
  expect(Object.keys((await sent).postDataJSON()).sort()).toEqual(['add', 'costCenter', 'id', 'remove']);
  await expect(row).toContainText('Kostenstelle KST-7');
  // the planner says so, too
  await page.goto(`/admin/dienstplan?w=${next}`);
  await page.getByRole('navigation', { name: 'Abteilung' }).getByRole('link', { name: `${name} · über Budget` }).click();
  await expect(page.getByTestId('budget-status')).toContainText('€ 50 über Budget');
  await page.goto(`/admin/kosten?w=${next}`);
  await row.getByRole('button', { name: `${name} bearbeiten` }).click();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Abteilung löschen' }).click();
  await expect(row).toHaveCount(0);
  await ctx.close();
});

test('countersigning: a month approved without its person is confirmed on the phone', async ({ browser, page }) => {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const [year, month] = [first.getUTCFullYear(), first.getUTCMonth() + 1];
  const m = `${year}-${String(month).padStart(2, '0')}`;
  const p = await createPerson(browser, 'Gerda Gegen', { startDate: `${m}-01`, trackingStart: `${m}-01` });
  const owner = await ownerContext(browser);
  const approved = await owner.request.post('/api/periods', { data: { action: 'approve', gapsSeen: true, userId: p.id, year, month } });
  expect(approved.status(), await approved.text()).toBe(200);
  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, p.email);
  await page.goto('/app');
  await page.getByRole('link', { name: 'Prüfen & bestätigen' }).click();
  await expect(page.getByTestId('confirm-month')).toContainText('ohne dass du diese Fassung bestätigt hast');
  await page.getByRole('button', { name: 'Zeiten sind richtig' }).click();
  await expect(page.getByText(/Du hast die Zeiten dieses Monats am .* bestätigt/)).toBeInViewport();
  await expect(page.getByTestId('confirm-month')).toHaveCount(0);
  await page.goto('/app');
  await expect(page.getByRole('link', { name: 'Prüfen & bestätigen' })).toHaveCount(0);
  const admin = await owner.newPage();
  await admin.goto('/admin/freigaben');
  await expect(admin.getByRole('listitem').filter({ hasText: 'Gerda Gegen' }).last()).toContainText('gegengezeichnet');
  await owner.close();
});

test('notices: written to one person, read on the phone, and the writer sees it', async ({ browser, page }) => {
  const name = `Mona Mitteilung ${Date.now()}`;
  const p = await createPerson(browser, name);
  const owner = await ownerContext(browser);
  const office = await owner.newPage();
  await office.goto('/admin/mitteilungen');
  await office.waitForLoadState('networkidle');
  await office.getByRole('button', { name: 'Mitteilung schreiben' }).click();
  const sheet = office.getByRole('dialog');
  await sheet.getByLabel('An', { exact: true }).selectOption('people');
  await sheet.getByLabel(name).check();
  await sheet.getByLabel('Betreff').fill('Neue Öffnungszeiten');
  await sheet.getByLabel('Text').fill('Ab Montag öffnen wir um 7 Uhr.\nMehr dazu: https://example.com/zeiten.');
  await sheet.getByRole('button', { name: 'Senden' }).click();
  await expect(office.getByRole('status').filter({ hasText: 'Gesendet an 1 Person.' })).toBeVisible();
  const sent = office.getByTestId('sent-notice').filter({ hasText: name }); // ended ones move to the end
  await expect(sent).toContainText('0 von 1 gelesen');

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, p.email);
  await page.goto('/app');
  const notice = page.getByTestId('notice');
  await expect(notice).toContainText('Ab Montag öffnen wir um 7 Uhr.');
  await expect(notice.getByRole('link')).toHaveAttribute('href', 'https://example.com/zeiten');
  await notice.getByRole('button', { name: 'Gelesen' }).click();
  await expect(notice).toHaveCount(0);
  await page.goto('/app/mitteilungen');
  await expect(page.getByTestId('notice')).toContainText('Gelesen am');

  await office.reload();
  await expect(sent).toContainText('1 von 1 gelesen');
  office.on('dialog', (d) => d.accept());
  await sent.getByRole('button', { name: 'Neue Öffnungszeiten beenden' }).click();
  await expect(sent).toContainText('beendet');
  await page.reload();
  await expect(page.getByTestId('notice')).toHaveCount(0);
  await owner.close();
});

test('payslips: one file for all, checked, handed out, and everybody opens only the own', async ({ browser, page }) => {
  const [anna, bert] = [`Anna Abrechnung${Date.now()}`, `Bert Beleg${Date.now()}`];
  const p = await createPerson(browser, anna);
  await createPerson(browser, bert);
  const pdf = await payslipPdf([['Lohnabrechnung', anna, 'Netto 2.101,11, ausbezahlt am Monatsletzten'], ['Fortsetzung der Abrechnung, Summen und Lohnnebenkosten'], ['Lohnabrechnung', bert, 'Netto 2.202,22, ausbezahlt am Monatsletzten'], ['Kontrollsumme aller Dienstnehmer:innen']]);
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const office = await owner.newPage();
  await office.goto('/admin/dokumente');
  await office.getByRole('link', { name: 'Dokumente verteilen' }).click();
  await office.waitForLoadState('networkidle');
  await office.getByLabel('Zusatz (optional)').fill(`Probe ${anna.slice(-6)}`);
  await office.getByLabel('PDF-Dateien').setInputFiles({ name: 'alle.pdf', mimeType: 'application/pdf', buffer: Buffer.from(pdf) });
  await office.getByRole('button', { name: 'Seiten zuordnen' }).click();
  await expect(office.getByText('2 von 4 Seiten zugeordnet, 2 Personen.')).toBeVisible();
  const line = (n: number) => office.getByTestId('page-line').filter({ hasText: new RegExp(`^Seite ${n}(?!\\d)`) });
  await expect(line(1)).toContainText(`Erkannt am Name`);
  await expect(line(2)).toContainText('Kein Name, vielleicht eine Folgeseite');
  expect(await office.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const give = office.getByRole('button', { name: 'An 2 Personen verteilen' });
  await expect(give).toBeDisabled();
  await line(2).getByRole('combobox').selectOption({ label: anna });
  await office.getByRole('button', { name: 'Offene Seiten nicht verteilen' }).click();
  await office.getByLabel(/Per E-Mail Bescheid geben/).uncheck();
  await give.click();
  await expect(office.getByRole('status')).toContainText('2 Dokumente verteilt.');
  const given = office.getByTestId('given-documents').filter({ hasText: `Probe ${anna.slice(-6)}` });
  await expect(given).toContainText('0 von 2 geöffnet');

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, p.email);
  await page.goto('/app');
  const card = page.getByTestId('new-documents');
  const href = await card.getByRole('link', { name: /Lohnzettel .* speichern/ }).getAttribute('href');
  const own = await page.request.get(href!);
  expect(own.headers()['content-type']).toBe('application/pdf');
  const { pages } = await readText(await own.body());
  expect(pages).toHaveLength(2);
  expect(pages.join()).toContain(anna);
  expect(pages.join()).not.toContain(bert);
  await page.goto('/app/dokumente');
  await expect(page.getByTestId('my-documents')).toContainText('Lohnzettel');
  await page.goto('/app');
  await expect(card).toHaveCount(0);

  await office.reload();
  await expect(given).toContainText('1 von 2 geöffnet');
  await given.locator('summary').click();
  office.on('dialog', (d) => d.accept());
  await given.getByRole('button', { name: new RegExp(`von ${bert} löschen`) }).click();
  await expect(given).toContainText('1 von 1 geöffnet');
  await owner.close();
});

test('somebody who left still has access: shown on the overview, ended there', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Ella Exit ${Date.now() % 1e6}`;
  await createPerson(browser, name, { startDate: '2026-01-01', endDate: '2026-03-31' });
  const page = await owner.newPage();
  await page.goto('/admin');
  const row = page.getByTestId('open-access').getByRole('listitem').filter({ hasText: name });
  await expect(row).toContainText('letzter Arbeitstag 31.3.2026');
  await expect(row).not.toContainText('von selbst');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  page.on('dialog', (d) => d.accept());
  await row.getByRole('button', { name: 'Zugang beenden' }).click();
  await expect(row).toHaveCount(0);

  await page.goto('/admin/einstellungen#zugang');
  await expect(page.getByLabel('Zugang beenden')).toHaveValue('');
  await page.getByLabel('Zugang beenden').selectOption('90');
  const card = page.locator('#zugang');
  await card.getByRole('button', { name: 'Speichern' }).click();
  await expect(card.getByRole('status')).toHaveText('Gespeichert.');
  await page.reload();
  await expect(page.getByLabel('Zugang beenden')).toHaveValue('90');
  expect((await owner.request.patch('/api/admin/org', { data: { accessAfterLeaving: null } })).status()).toBe(200);
  await owner.close();
});

test('a hold keeps a person out of the yearly deletion', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Petra Prozess ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2026-01-01' });
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${p.id}?tab=stammdaten`);
  await page.getByLabel('Grund', { exact: true }).fill('GZ 12 Cga 3/26');
  await page.getByRole('button', { name: 'Löschsperre setzen' }).click();
  await expect(page.getByTestId('hold')).toContainText('GZ 12 Cga 3/26');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.goto('/admin/einstellungen#loeschlauf');
  await page.getByTestId('held').getByRole('link', { name }).click();
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Löschsperre aufheben' }).click();
  await expect(page.getByRole('button', { name: 'Löschsperre setzen' })).toBeVisible();
  await owner.close();
});

test('the tables of the office fit a phone without sliding them', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const page = await owner.newPage();
  for (const path of ['/admin', '/admin/mitarbeiter', '/admin/export', '/admin/projekte', '/admin/protokoll']) {
    await page.goto(path);
    const table = page.locator('table').first();
    await expect(table, path).toBeVisible();
    expect(await table.evaluate((t) => t.parentElement!.scrollWidth - t.parentElement!.clientWidth), path).toBeLessThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), path).toBeLessThanOrEqual(360);
  }
  await page.goto('/admin');
  // what used to be far to the right is on the first line of the row
  const box = (await page.locator('tbody tr').first().locator('.stack-top').boundingBox())!;
  expect(box.x + box.width).toBeLessThanOrEqual(360);
  await page.setViewportSize({ width: 1280, height: 800 });
  await expect(page.getByRole('columnheader', { name: 'Saldo' })).toBeVisible();
  await owner.close();
});

test('a department and a name narrow the lists of the office', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const mark = Date.now() % 1e6;
  const [inside, outside] = [`Dora Drinnen ${mark}`, `Otto Draussen ${mark}`];
  const p = await createPerson(browser, inside, { startDate: '2026-01-01' });
  await createPerson(browser, outside, { startDate: '2026-01-01' });
  const made = await owner.request.post('/api/admin/departments', { data: { name: `Filter ${mark}`, costCenter: null, weeklyBudget: null, add: [p.id] } });
  expect(made.status(), await made.text()).toBe(201);
  const page = await owner.newPage();
  await page.goto('/admin');
  const rows = page.locator('table tbody tr');
  await expect(rows.filter({ hasText: outside })).toHaveCount(1);
  await page.getByRole('navigation', { name: 'Abteilung' }).getByRole('link', { name: `Filter ${mark}` }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(inside);
  await page.getByText('‹', { exact: true }).click();
  await expect(page).toHaveURL(/m=\d{4}-\d{2}&abt=/);
  await expect(rows).toHaveCount(1);

  await page.goto('/admin/abwesenheiten');
  await page.getByRole('navigation', { name: 'Abteilung' }).getByRole('link', { name: `Filter ${mark}` }).click();
  await expect(page.getByTestId('vacation-accounts').getByRole('listitem')).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  await page.goto(`/admin/mitarbeiter?q=${mark}`);
  await expect(rows).toHaveCount(2);
  await page.getByRole('searchbox', { name: 'Person suchen' }).fill(`${mark} otto`);
  await page.getByRole('button', { name: 'Suchen' }).click();
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText(outside);
  await page.goto('/admin/mitarbeiter?q=niemandheisstso');
  await expect(page.getByRole('status').filter({ hasText: 'Niemand gefunden' })).toBeVisible();
  expect((await owner.request.delete('/api/admin/departments', { data: { id: (await made.json()).department.id } })).ok()).toBe(true);
  await owner.close();
});

test('flexitime: limits, frame and core time are set once and shown with the month', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const p = await createPerson(browser, `Gitta Gleit ${Date.now() % 1e6}`, { gleitzeit: true, startDate: '2025-12-01', openingBalanceMinutes: -720 });
  const page = await owner.newPage();
  await page.goto('/admin/einstellungen');
  await page.getByLabel('Gleitzeitperiode').selectOption('1');
  await page.getByLabel('Gleitzeit: Guthaben übertragbar bis (h)').fill('viel');
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText(/^Nicht gespeichert: .*Guthaben/)).toBeVisible();
  await page.getByLabel('Gleitzeit: Guthaben übertragbar bis (h)').fill('');
  await page.getByLabel('Gleitzeit: Zeitschuld übertragbar bis (h)').fill('10,5');
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Gleitzeit: Zeitschuld übertragbar bis (h)')).toHaveValue('10,5');
  await page.goto(`/admin/mitarbeiter/${p.id}?m=2026-02`);
  await expect(page.getByText('Gleitzeitperiode bis 28.2.2026: übertragbar sind höchstens 10:30 h Zeitschuld.')).toBeVisible();
  await expect(page.getByText('Ende der Gleitzeitperiode: Zeitschuld 12:00 h, übertragbar sind 10:30 h.').first()).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  // the hours of the agreement: when people may begin and end, and when they have to be there
  await page.goto('/admin/einstellungen');
  await page.getByLabel('Gleitzeitrahmen von').fill('06:00');
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText('Nicht gespeichert: Bitte bei „Gleitzeitrahmen“ Beginn und Ende angeben oder beides leer lassen.')).toBeVisible();
  await page.getByLabel('Gleitzeitrahmen bis').fill('20:00');
  await page.getByLabel('Kernzeit von').fill('09:00');
  await page.getByLabel('Kernzeit bis').fill('21:00');
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText('Nicht gespeichert: Die Kernzeit muss im Gleitzeitrahmen liegen.')).toBeVisible();
  await page.getByLabel('Kernzeit bis').fill('15:00');
  await page.getByRole('group', { name: 'Kernzeit an diesen Tagen' }).getByRole('button', { name: 'Fr' }).click();
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Kernzeit bis')).toHaveValue('15:00');
  await expect(page.getByRole('group', { name: 'Kernzeit an diesen Tagen' }).getByRole('button', { name: 'Fr' })).toHaveAttribute('aria-pressed', 'false');
  if (process.env.SHOT) await page.getByRole('group', { name: 'Kernzeit', exact: true }).screenshot({ path: `${process.env.SHOT}/kernzeit.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  // Thursday and Friday
  for (const date of ['2026-02-05', '2026-02-06']) expect((await owner.request.post('/api/entries', { data: { userId: p.id, date, start: '05:30', end: '14:00', breakMinutes: 30 } })).ok()).toBeTruthy();
  await page.goto(`/admin/mitarbeiter/${p.id}?m=2026-02`);
  await expect(page.getByText('0:30 h außerhalb des Gleitzeitrahmens (06:00–20:00)').first()).toBeVisible();
  await expect(page.getByText('Kernzeit 09:00–15:00, gearbeitet von 05:30 bis 14:00.').first()).toBeVisible();
  const own = await (await browser.newContext({ viewport: { width: 360, height: 740 } })).newPage();
  await login(own, p.email);
  await own.goto('/app/profil');
  await expect(own.getByText('Kernzeit 09:00–15:00 (Mo, Di, Mi, Do)')).toBeVisible();
  await own.context().close();
  expect((await owner.request.patch('/api/admin/org', { data: { rules: { flexPeriodMonths: 12, flexCreditMinutes: null, flexDebtMinutes: null, flexFrame: null, flexCore: null } } })).status()).toBe(200);
  await owner.close();
});

test('reopening a month: the next one opens with it when a week belongs to both', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const p = await createPerson(browser, `Wanda Woche ${Date.now() % 1e6}`, { startDate: '2026-02-01' });
  for (const month of [2, 3]) expect((await owner.request.post('/api/periods', { data: { action: 'approve', gapsSeen: true, userId: p.id, year: 2026, month } })).status()).toBe(200);
  expect((await owner.request.patch('/api/admin/users', { data: { id: p.id, employment: { ...EMPLOYMENT, startDate: '2026-02-01', weeklyMinutes: 1800 } } })).status()).toBe(200);
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${p.id}?m=2026-02`);
  await expect(page.getByText('Gegenzeichnung offen')).toBeInViewport({ ratio: 1 });
  await page.getByTestId('reopen-period').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Nötig, wenn du Tage in der Woche 23.2. – 1.3.2026 änderst');
  await expect(dialog).toContainText('März 2026 ist schon freigegeben und bleibt unverändert.');
  await dialog.getByLabel('Auch März 2026 öffnen').check();
  await expect(dialog).not.toContainText('bleibt unverändert');
  await expect(dialog.getByLabel('Wie bei der Freigabe')).toBeChecked();
  await expect(dialog.getByText(/^März 2026: Soll \d+:\d\d h → 132:00 h/)).toBeVisible();
  await dialog.getByLabel('Grund').fill('Nachtrag in der letzten Woche');
  expect(await dialog.evaluate((d) => Array.from(d.querySelectorAll('*')).some((x) => x.getBoundingClientRect().right > 360))).toBe(false);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/oeffnen.png` });
  await dialog.getByRole('button', { name: 'Beide Monate öffnen' }).click();
  await expect(dialog).toHaveCount(0);
  for (const m of ['2026-02', '2026-03']) {
    await page.goto(`/admin/mitarbeiter/${p.id}?m=${m}`);
    await expect(page.getByText('Wieder geöffnet', { exact: true })).toBeVisible();
  }
  await owner.close();
});

test('long sick leave: the export page leads to the subsidy, which is marked as claimed', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Karla Krank ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2020-01-01' });
  const day = (n: number) => localDate(new Date(Date.now() - n * 864e5));
  // so long ago that the many people of the other tests were not there yet: above 50 there is no subsidy
  for (const [from, to] of [[1000, 981], [900, 895]]) expect((await owner.request.post('/api/absences', { data: { userId: p.id, type: 'sick', dateFrom: day(from), dateTo: day(to) } })).status()).toBe(201);
  const page = await owner.newPage();
  await page.goto('/admin/export');
  await page.locator('.card').filter({ hasText: 'Zuschuss der AUVA' }).getByRole('link', { name: 'Ansehen' }).click();
  const open = page.getByTestId('subsidy-open').getByRole('listitem').filter({ hasText: name });
  await expect(open).toContainText('20 Tage');
  await expect(open).toContainText('Zuschuss für höchstens 10 Tage bei Krankheit.');
  await expect(page.getByText(/^Vier bis zehn Tage/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/auva.png`, fullPage: true });
  await open.getByRole('button', { name: 'Beantragt' }).click();
  await expect(open).toHaveCount(0);
  await page.getByText(/^Erledigt/).click();
  const done = page.getByRole('listitem').filter({ hasText: name }).filter({ hasText: 'beantragt' }).first();
  await done.getByRole('button', { name: 'Zurücksetzen' }).click();
  await expect(open).toHaveCount(1);
  await owner.close();
});

test('sick for longer than the pay goes on: the team page says when it ends, the export page which days', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Lukas Langzeit ${Date.now() % 1e6}`;
  const day = (n: number) => localDate(new Date(Date.now() - n * 864e5));
  const p = await createPerson(browser, name, { startDate: day(200) });
  // six weeks in the first year are over since about two weeks ago, the four at half pay end in about two
  expect((await owner.request.post('/api/absences', { data: { userId: p.id, type: 'sick', dateFrom: day(56), dateTo: day(-3) } })).status()).toBe(201);
  const page = await owner.newPage();
  await page.goto('/admin');
  await expect(page.getByTestId('coming').getByRole('listitem').filter({ hasText: name })).toContainText('kein Entgelt vom Betrieb mehr');
  await page.goto(`/admin/export?m=${day(0).slice(0, 7)}`);
  await expect(page.getByTestId('reduced-pay').getByRole('listitem').filter({ hasText: name })).toContainText('halbes Entgelt für');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.getByTestId('reduced-pay').screenshot({ path: `${process.env.SHOT}/entgelt.png` });
  await owner.close();
});

test('personnel numbers and open vacation are entered for everybody at once', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Resi Rest ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2020-01-01' });
  const page = await owner.newPage();
  await page.goto('/admin/mitarbeiter');
  await page.getByTestId('vacation-hint').getByRole('link', { name: 'Eintragen' }).click();
  await page.waitForLoadState('networkidle');
  await page.getByLabel(`Personalnummer von ${name}`).fill('4711');
  await page.getByLabel(`Offene Urlaubstage von ${name}`).fill('viele');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Bitte die Tage als Zahl angeben')).toBeVisible();
  await page.getByLabel(`Offene Urlaubstage von ${name}`).fill('12,5');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/angaben.png` });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('1 Person gespeichert.')).toBeVisible();
  await expect(page.getByText(name)).toHaveCount(0);
  await page.goto(`/admin/mitarbeiter/${p.id}?tab=urlaub`);
  await expect(page.getByTestId('vacation-bookings')).toContainText('12,5 Tage');
  await owner.close();
});

test('open vacation of somebody hired not long ago is proposed', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Nina Neuling ${Date.now() % 1e6}`;
  const last = Number(today.slice(0, 4)) - 1;
  const p = await createPerson(browser, name, { startDate: `${last}-11-02` });
  const page = await owner.newPage();
  await page.goto('/admin/mitarbeiter/angaben');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: `50 offene Tage bei ${name} einsetzen` }).click();
  await expect(page.getByLabel(`Offene Urlaubstage von ${name}`)).toHaveValue('50');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/vorschlag.png`, fullPage: true });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('1 Person gespeichert.')).toBeVisible();
  await page.goto(`/admin/mitarbeiter/${p.id}?tab=urlaub`);
  await expect(page.getByTestId('vacation-bookings')).toContainText('50 Tage');
  await owner.close();
});

test('an account created by mistake can be removed as long as it has no records', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 390, height: 844 });
  const name = `Ines Irrtum ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name);
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${p.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Person entfernen' }).click();
  await page.waitForURL('**/admin/mitarbeiter');
  await expect(page.getByText(name)).toHaveCount(0);
  await owner.close();
});

test('settings: hours from 38,5 to 40 are extra hours or overtime, with one tick', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const page = await owner.newPage();
  await page.goto('/admin/einstellungen');
  await page.waitForLoadState('networkidle');
  const box = page.getByTestId('difference-hours');
  await expect(box).toHaveCount(0);
  // nothing is saved here: the other tests work with 40 hours
  await page.getByLabel('Normalarbeitszeit / Woche (h)').fill('38,5');
  const tick = box.getByRole('checkbox');
  await expect(tick).toBeChecked();
  await expect(box).toContainText('Bis du das angibst, stehen sie unter der Lohnart Mehrarbeit');
  await box.getByLabel('Zuschlag für diese Stunden laut Kollektivvertrag').selectOption('low');
  await expect(box).toContainText('auch für die ersten 1,5 Stunden je Woche');
  await expect(box).toContainText('Sie bekommen die Lohnart 1060.');
  await box.getByLabel('Zuschlag für diese Stunden laut Kollektivvertrag').selectOption('high');
  await expect(box).toContainText('erst über der vollen Wochenarbeitszeit');
  if (process.env.SHOT) await box.screenshot({ path: `${process.env.SHOT}/bis40.png` });
  await tick.uncheck();
  await expect(page.getByLabel('Überstunden ab (h/Woche)')).toHaveValue('38,5');
  await expect(box.getByRole('combobox')).toHaveCount(0);
  await tick.check();
  await expect(page.getByLabel('Überstunden ab (h/Woche)')).toHaveValue('40');
  await expect(page.getByLabel('Vollzeitgrenze für Mehrarbeit (h/Woche)')).toHaveValue('40');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await owner.close();
});

test('settings: one button saves every block that was changed', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 390, height: 844 });
  const page = await owner.newPage();
  await page.goto('/admin/einstellungen');
  await page.waitForLoadState('networkidle');
  const bar = page.getByTestId('settings-unsaved');
  await expect(bar).toHaveCount(0);
  const before = { address: await page.getByLabel('Adresse').inputValue(), pause: await page.getByLabel('Mindestpause (min)').inputValue() };
  await page.getByLabel('Adresse').fill('Testgasse 5, 1010 Wien');
  await page.getByLabel('Mindestpause (min)').fill('35');
  await expect(bar).toContainText('Betrieb, Arbeitszeitregeln');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/speichern.png` });
  await bar.getByRole('button', { name: 'Alles speichern' }).click();
  await expect(bar).toHaveCount(0);
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Adresse')).toHaveValue('Testgasse 5, 1010 Wien');
  await expect(page.getByLabel('Mindestpause (min)')).toHaveValue('35');
  await page.getByLabel('Adresse').fill(before.address);
  await page.getByLabel('Mindestpause (min)').fill(before.pause);
  await bar.getByRole('button', { name: 'Alles speichern' }).click();
  await expect(bar).toHaveCount(0);
  await owner.close();
});

test('access for the tax adviser: back to the export, and an account without time pages', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 390, height: 844 });
  const page = await owner.newPage();
  await page.goto('/admin/mitarbeiter/neu?rolle=payroll');
  await page.waitForLoadState('networkidle');
  const email = `kanzlei.${Date.now()}@example.at`;
  await page.getByLabel('Name', { exact: true }).fill('Kanzlei Huber');
  await page.getByLabel(/E-Mail-Adresse \(Login\)/).fill(email);
  await page.locator('form button.btn-primary').last().click();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/lohn.png` });
  await expect(page.getByTestId('payroll-added')).toContainText(`Die Einladung ging an ${email}.`);
  const id = new URL(page.url()).searchParams.get('zugang');
  await page.goto(`/admin/mitarbeiter/${id}`);
  await expect(page.getByText('Zugang für die Lohnverrechnung')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Urlaub', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Kanzlei Huber');
  expect((await owner.request.patch('/api/admin/users', { data: { id, active: false } })).ok()).toBe(true);
  await owner.close();
});

test('roster check: weekend work can be allowed where it is missed', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Wanda Wochenende ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name);
  for (const date of ['2027-05-08', '2027-05-09']) expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date, start: '08:00', end: '16:00', breakMinutes: 30, location: 'office', projectId: null, note: null } } })).ok()).toBe(true);
  const page = await owner.newPage();
  try {
    await page.goto('/admin/dienstplan?w=2027-05-03');
    await page.waitForLoadState('networkidle');
    await page.getByRole('button', { name: 'AZG-Prüfung' }).click();
    const missed = page.getByRole('listitem').filter({ hasText: name }).filter({ hasText: 'Wochenendruhe' });
    await expect(missed).toBeVisible();
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/wochenende.png` });
    await page.getByRole('button', { name: 'Ja, bei uns ist Wochenendarbeit erlaubt' }).click();
    await expect(missed).toHaveCount(0);
    await expect(page.getByRole('button', { name: /Wochenendarbeit erlaubt/ })).toHaveCount(0);
  } finally {
    await owner.request.patch('/api/admin/org', { data: { rules: { weekendWork: false } } });
    await owner.close();
  }
});

test('roster on a phone: one day of the week at a time', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Rosa Plan ${Date.now() % 1e6}`;
  await createPerson(browser, name, { startDate: '2025-12-01' });
  await createPerson(browser, `Donaudampfschifffahrtskapitän ${Date.now() % 1e6}`, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-02-01');
  await page.waitForLoadState('networkidle');
  const day = page.getByRole('group', { name: 'Tag' });
  await expect(day.getByRole('button')).toHaveCount(7);
  // the days are near the top; what is needed less often waits behind a button
  expect((await day.boundingBox())!.y).toBeLessThan(740);
  await expect(page.getByRole('button', { name: 'Drucken' })).toBeHidden();
  await page.getByRole('button', { name: 'Weitere' }).click();
  await expect(page.getByRole('link', { name: 'Qualifikationen' })).toBeVisible();
  await page.getByRole('button', { name: 'Weniger' }).click();
  await expect(page.getByRole('button', { name: 'Mehrere ändern' })).toBeHidden();
  await day.getByRole('button', { name: /^Mi 3\.2\.,/ }).click();
  await expect(page.getByRole('columnheader', { name: /^(Mo|Di|Mi|Do|Fr|Sa|So) / })).toHaveText([/^Mi 03\.02\.$/]);
  await page.getByRole('button', { name: `Schicht hinzufügen: ${name}, 3.2.` }).click();
  await expect(page.getByLabel('Datum')).toHaveValue('2027-02-03');
  const sheet = page.getByRole('dialog', { name: `Schicht planen · ${name}` });
  await sheet.getByLabel('Beginn').fill('');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByRole('alert')).toHaveText('Bitte Datum, Beginn und Ende angeben.');
  await sheet.getByLabel('Beginn').fill('10:00');
  await sheet.getByLabel('Ende').fill('14:00');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet).toBeHidden();
  await expect(day.getByRole('button', { name: 'Mi 3.2., 1 im Dienst' })).toHaveAttribute('aria-pressed', 'true');
  const shift = page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: /10:00–14:00/ });
  await expect(shift).toBeVisible();
  // only that day is shown, and nothing slides sideways
  await day.getByRole('button', { name: /^Do 4\.2\.,/ }).click();
  await expect(shift).toBeHidden();
  expect(await page.locator('.card.overflow-x-auto').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  // an upright tablet has the whole week without sliding
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(shift).toBeVisible();
  expect(await page.locator('.card.overflow-x-auto').evaluate((e) => e.scrollWidth - e.clientWidth)).toBe(0);
  // a wide screen has the whole week
  await page.setViewportSize({ width: 1200, height: 800 });
  await expect(shift).toBeVisible();
  await expect(day).toBeHidden();
  await owner.close();
});

test('days worked without a roster are named, can be entered at once, and the next shift starts with the times of the last', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const name = `Wilma ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2026-03-01', trackingStart: '2026-03-03', targetMode: 'plan', openingBalanceMinutes: 0 });
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${p.id}?m=2026-03`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Mehrere Tage eintragen' }).click();
  const sheet = page.getByRole('dialog', { name: 'Mehrere Tage eintragen' });
  // nobody knows which of these days were worked: never all at once
  await expect(sheet.getByRole('button', { name: 'In alle Tage übernehmen' })).toHaveCount(0);
  await sheet.getByLabel('Beginn, alle Tage').fill('06:00');
  await sheet.getByLabel('Ende, alle Tage').fill('12:00');
  for (const day of ['Di, 3.3.', 'Mi, 4.3.']) await sheet.getByRole('button', { name: `${day}: Zeit von oben` }).click();
  await sheet.getByRole('button', { name: '2 Tage eintragen' }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('unplanned')).toContainText('2 Tage ohne Dienstplan gearbeitet');
  await expect(page.getByTestId('before-account')).toHaveCount(0);
  expect((await owner.request.post('/api/entries', { data: { userId: p.id, date: '2026-03-02', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office', type: 'work' } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByTestId('before-account')).toContainText('beginnt am 3.3.2026');
  await expect(page.locator('[id="2026-03-02"]')).toContainText('zählt nicht fürs Zeitkonto');

  await page.getByTestId('unplanned').getByRole('link', { name: 'Schichten nachtragen' }).click();
  await page.waitForURL(/w=2026-03-02/);
  await page.waitForLoadState('networkidle');
  const plan = page.getByRole('dialog');
  await page.getByRole('button', { name: /^Di 3\.3\.,/ }).click();
  await page.getByRole('button', { name: `Schicht hinzufügen: ${name}, 3.3.` }).click();
  await plan.getByLabel('Beginn').fill('06:00');
  await plan.getByLabel('Ende').fill('12:00');
  await plan.getByRole('button', { name: 'Speichern' }).click();
  await expect(plan).toBeHidden();
  await page.getByRole('button', { name: /^Mi 4\.3\.,/ }).click();
  await page.getByRole('button', { name: `Schicht hinzufügen: ${name}, 4.3.` }).click();
  await expect(plan.getByLabel('Beginn')).toHaveValue('06:00');
  await expect(plan.getByLabel('Ende')).toHaveValue('12:00');
  await owner.close();
});

test('somebody without an e-mail address gets a link by WhatsApp and enters their own', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const stamp = Date.now() % 1e6;
  const name = `Lukas Link ${stamp}`;
  const made = await owner.request.post('/api/admin/users', { data: { name, email: null, role: 'employee', phone: '0664 1234567', employment: { weeklyMinutes: 1200, workDays: [1, 2, 3], recordMode: 'full', gleitzeit: false, allIn: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0 } } });
  expect(made.ok(), await made.text()).toBe(true);
  const page = await owner.newPage();
  await page.goto('/admin/mitarbeiter?links=1');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: `Link für ${name} erstellen` }).click();
  const href = (await page.getByRole('link', { name: `Link für ${name} per WhatsApp senden` }).getAttribute('href'))!;
  expect(href).toMatch(/^https:\/\/wa\.me\/436641234567\?text=Hallo/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const token = decodeURIComponent(href).match(/\/einladung#([\w-]+)/)![1];

  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-AT' });
  const mine = await phone.newPage();
  await mine.goto(`/einladung#${token}`);
  await expect(mine.getByRole('heading', { name: /^Dein Zugang bei / })).toBeVisible();
  await expect(mine.getByText(`Hallo ${name},`)).toBeVisible();
  await mine.getByLabel('E-Mail-Adresse').fill(`lukas.${stamp}@example.at`);
  await mine.getByRole('button', { name: 'Code anfordern' }).click();
  const code = (await mine.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0];
  await mine.reload(); // back from the mail app
  await mine.getByLabel('6-stelliger Code').fill(code);
  await mine.getByRole('button', { name: 'Anmelden' }).click();
  await mine.waitForURL(/\/app/);
  await mine.goto(`/einladung#${token}`);
  await expect(mine.getByRole('alert').filter({ hasText: 'Dieser Link gilt nicht mehr' })).toBeVisible();
  await phone.close();

  // two people on the same phone: the second link starts from the beginning, not with the address of the first
  const links: string[] = [];
  for (const who of [`Mira ${stamp}`, `Nadja ${stamp}`]) {
    const r = await owner.request.post('/api/admin/users', { data: { name: who, email: null, role: 'employee', employment: { weeklyMinutes: 1200, workDays: [1, 2, 3], recordMode: 'full', gleitzeit: false, allIn: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0 } } });
    const { id } = (await r.json()).user;
    links.push(new URL((await (await owner.request.post('/api/admin/users/link', { data: { userId: id } })).json()).link).hash);
  }
  const shared = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: 'de-AT' });
  const both = await shared.newPage();
  await both.goto(`/einladung${links[0]}`);
  await both.getByLabel('E-Mail-Adresse').fill(`mira.${stamp}@example.at`);
  await both.getByRole('button', { name: 'Code anfordern' }).click();
  await expect(both.getByLabel('6-stelliger Code')).toBeVisible();
  await both.goto(`/einladung${links[1]}`);
  await expect(both.getByText(`Hallo Nadja ${stamp},`)).toBeVisible();
  await expect(both.getByLabel('E-Mail-Adresse')).toHaveValue('');
  await shared.close();

  await page.reload();
  await expect(page.getByRole('row').filter({ hasText: name })).toContainText(`lukas.${stamp}@example.at`);
  await owner.close();
});

test('the button of an invitation brings the address along', async ({ page }) => {
  await page.goto('/login#anna%40beispiel.at');
  await expect(page.getByLabel('E-Mail-Adresse')).toHaveValue('anna@beispiel.at');
  expect(page.url()).not.toContain('#');
  // damaged on the way
  await page.goto('/login?x#100%@firma.at');
  await expect(page.getByLabel('E-Mail-Adresse')).toHaveValue('');
});

test('somebody drops out of a class: who can do the same comes first', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const stamp = Date.now() % 1e6;
  const [sara, kim] = await Promise.all([`Sara Kurs ${stamp}`, `Kim Kurs ${stamp}`, `Rita Empfang ${stamp}`].map((name) => createPerson(browser, name, { startDate: '2025-12-01' })));
  const post = async (path: string, data: object) => {
    const res = await owner.request.post(path, { data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const { qualification } = await post('/api/admin/qualifications', { name: `Yoga ${stamp}`, set: [{ userId: sara.id, validUntil: null }] });
  await post('/api/admin/shifts', { action: 'upsert', shift: { userId: sara.id, date: '2027-06-02', start: '18:00', end: '19:00', breakMinutes: 0, location: 'office', note: null } });
  const page = await owner.newPage();
  const open = async () => {
    await page.setViewportSize({ width: 1200, height: 900 });
    await page.goto('/admin/dienstplan?w=2027-05-31');
    await page.waitForLoadState('networkidle');
    await page.getByRole('row', { name: new RegExp(`Sara Kurs ${stamp}`) }).getByRole('button', { name: /18:00–19:00/ }).click();
    await page.getByRole('button', { name: 'Ersatz finden' }).click();
    const sheet = page.getByRole('dialog', { name: 'Ersatz finden' });
    await expect(sheet.getByTestId('candidate').first()).toBeVisible();
    await page.setViewportSize({ width: 360, height: 740 });
    return sheet;
  };
  // nobody else: said instead of a list that looks as if anybody would do
  await expect((await open()).getByTestId('nobody-shares')).toContainText(`Sara Kurs ${stamp} hat „Yoga ${stamp}“ hinterlegt`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/ersatz-niemand.png` });
  await post('/api/admin/qualifications', { id: qualification.id, name: `Yoga ${stamp}`, set: [{ userId: kim.id, validUntil: null }] });
  const sheet = await open();
  await expect(sheet.getByTestId('candidate').first()).toContainText(`Kim Kurs ${stamp}`);
  await expect(sheet.getByTestId('candidate').first()).toContainText(`kann auch Yoga ${stamp}`);
  await expect(sheet.getByTestId('nobody-shares')).toHaveCount(0);
  await expect(sheet.getByTestId('candidate').filter({ hasText: `Rita Empfang ${stamp}` })).not.toContainText('kann auch');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/ersatz-kurs.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await owner.close();
});

test('qualifications: a shift needs one, and only who has it can be given it', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const stamp = Date.now() % 1e6;
  const [able, other] = [`Karla Kann ${stamp}`, `Olga Ohne ${stamp}`];
  for (const name of [able, other]) await createPerson(browser, name, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  await page.goto('/admin/qualifikationen');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '+ Qualifikation anlegen' }).click();
  const form = page.getByRole('dialog', { name: 'Neue Qualifikation' });
  await form.getByLabel('Name', { exact: true }).fill(`Kranschein ${stamp}`);
  await form.getByRole('checkbox', { name: able }).check();
  await form.getByLabel(`${able}: gültig bis`).fill('2027-04-14');
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 360, height: 740 });
    await page.screenshot({ path: `${process.env.SHOT}/quali-form.png` });
    await page.setViewportSize({ width: 1200, height: 900 });
  }
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form).toBeHidden();
  const entry = page.getByTestId('qualifications').getByRole('listitem').filter({ has: page.getByRole('heading', { name: `Kranschein ${stamp}` }) });
  await expect(entry).toContainText(`${able} bis 14.4.2027`);
  // half a date is not saved as "without end"
  await entry.getByRole('button', { name: `Kranschein ${stamp} bearbeiten` }).click();
  const again = page.getByRole('dialog', { name: `Kranschein ${stamp}` });
  await again.getByLabel(`${able}: gültig bis`).press('Backspace');
  await again.getByRole('button', { name: 'Speichern' }).click();
  await expect(again.getByRole('alert')).toHaveText(`Bitte das Datum vollständig angeben oder ganz leeren: ${able}`);
  await again.getByRole('button', { name: 'Schließen' }).click();
  await page.reload();
  await expect(entry).toContainText(`${able} bis 14.4.2027`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/quali-list.png` });
  for (const width of [360, 1200]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  }

  await page.goto('/admin/dienstplan?w=2027-04-12');
  await page.waitForLoadState('networkidle');
  const row = page.getByTestId('open-shifts');
  await row.getByRole('button', { name: 'Offene Schicht hinzufügen: 14.4.' }).click();
  const sheet = page.getByRole('dialog', { name: 'Offene Schicht planen' });
  await sheet.getByLabel('Beginn').fill('10:00');
  await sheet.getByLabel('Ende').fill('14:00');
  await sheet.getByRole('button', { name: `Kranschein ${stamp}` }).click();
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await row.getByRole('button', { name: /10:00–14:00/ }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: `Kranschein ${stamp}` })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Jemanden finden' }).click();
  const find = page.getByRole('dialog', { name: 'Wer übernimmt die Schicht?' });
  await expect(find).toContainText(`braucht Kranschein ${stamp}`);
  await expect(find.getByRole('button', { name: `${other} einteilen` })).toHaveCount(0);
  await find.getByRole('button', { name: `${able} einteilen` }).click();
  await expect(page.getByText(`${able} übernimmt die Schicht.`)).toBeVisible();

  // whoever plans somebody without it is told at once and in the plan
  const cell = page.getByRole('row', { name: new RegExp(able) });
  await expect(cell.getByTestId('plan-lacks')).toHaveCount(0);
  await cell.getByRole('button', { name: /10:00–14:00/ }).click();
  const edit = page.getByRole('dialog', { name: /Schicht bearbeiten/ });
  await edit.getByLabel('Datum').fill('2027-04-15');
  await expect(edit.getByTestId('lacks')).toHaveText(`${able}: „Kranschein ${stamp}“ war nur bis 14.4.2027 gültig.`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/quali-shift.png` });
  await edit.getByRole('button', { name: 'Speichern' }).click();
  await expect(cell.getByTestId('plan-lacks')).toHaveText(`ohne Kranschein ${stamp}`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/quali-plan.png` });

  page.on('dialog', (d) => d.accept());
  await page.goto('/admin/qualifikationen');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: `Kranschein ${stamp} bearbeiten` }).click();
  await page.getByRole('button', { name: 'Löschen' }).click();
  await expect(page.getByRole('heading', { name: `Kranschein ${stamp}` })).toHaveCount(0);
  await owner.close();
});

test('open shift: planned without a person, somebody is found and the plan knows it', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const name = `Olaf Offen ${Date.now() % 1e6}`;
  await createPerson(browser, name, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-03-01');
  await page.waitForLoadState('networkidle');
  const row = page.getByTestId('open-shifts');
  await row.getByRole('button', { name: 'Offene Schicht hinzufügen: 4.3.' }).click();
  const sheet = page.getByRole('dialog', { name: 'Offene Schicht planen' });
  await sheet.getByLabel('Beginn').fill('10:00');
  await sheet.getByLabel('Ende').fill('14:00');
  await sheet.getByLabel('Personen').fill('2');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(row.getByRole('button', { name: /10:00–14:00/ })).toHaveCount(2);
  await expect(page.getByText(/· 2 offen/)).toBeVisible();
  await expect(page.getByTestId('open-hours')).toHaveText('dazu 7:00 h offen');
  await expect(page.getByTestId('open-cost')).toContainText('zum Durchschnittssatz');
  await row.getByRole('button', { name: /10:00–14:00/ }).first().click();
  await page.getByRole('dialog', { name: 'Offene Schicht' }).getByRole('button', { name: 'Jemanden finden' }).click();
  const find = page.getByRole('dialog', { name: 'Wer übernimmt die Schicht?' });
  await expect(find.getByTestId('same-shifts')).toContainText('noch 2-mal frei');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/gleiche.png` });
  await find.getByRole('button', { name: `${name} einteilen` }).click();
  await expect(page.getByText(`${name} übernimmt die Schicht.`)).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: /10:00–14:00/ })).toBeVisible();
  await expect(row.getByRole('button', { name: /10:00–14:00/ })).toHaveCount(1);
  // the other one is not needed any more; on a phone the strip says that it is missing
  await page.setViewportSize({ width: 360, height: 740 });
  await page.getByRole('group', { name: 'Tag' }).getByRole('button', { name: 'Do 4.3., 1 im Dienst, 1 offen' }).click();
  await row.getByRole('button', { name: /10:00–14:00/ }).click();
  await page.getByRole('button', { name: 'Schicht entfernen' }).click();
  await expect(row.getByRole('button', { name: /10:00–14:00/ })).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await owner.close();
});

test('everybody with open days reminded at once, what is coming up, and reminders by themselves', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const mark = `${Date.now() % 1e6}`;
  const inDays = (n: number) => localDate(new Date(Date.now() + n * 86400000));
  const people = [await createPerson(browser, `Ada Offen ${mark}`, { trackingStart: '2025-12-01' }), await createPerson(browser, `Bert Offen ${mark}`, { startDate: '2025-12-01', trackingStart: '2025-12-01', endDate: inDays(20) })];
  const made = await owner.request.post('/api/admin/departments', { data: { name: `Erinnern ${mark}`, costCenter: null, weeklyBudget: null, add: people.map((p) => p.id) } });
  const { id } = (await made.json()).department;
  const page = await owner.newPage();
  // the month before has open days in any case
  const last = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 15);
  await page.goto(`/admin?m=${last.getFullYear()}-${String(last.getMonth() + 1).padStart(2, '0')}&abt=${id}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Alle 2 erinnern' }).click();
  await expect(page.getByRole('status').filter({ hasText: '2 Erinnerungen gesendet.' })).toBeVisible();
  await page.getByRole('button', { name: 'Alle 2 erinnern' }).click();
  await expect(page.getByRole('status').filter({ hasText: `Keine Erinnerungen gesendet. Ada Offen ${mark} wurde heute schon erinnert.` })).toBeVisible();

  await page.goto(`/admin?abt=${id}`);
  await expect(page.getByTestId('coming').getByRole('listitem')).toHaveText([new RegExp(`Bert Offen ${mark} · letzter Arbeitstag am`)]);

  await page.goto('/admin/einstellungen');
  await page.waitForLoadState('networkidle');
  const box = page.getByLabel('Per E-Mail an offene Zeiten erinnern');
  await expect(box).not.toBeChecked();
  await box.click();
  await expect(page.getByText('Eingeschaltet.')).toBeVisible();
  await page.reload();
  await page.waitForLoadState('networkidle');
  await expect(box).toBeChecked();
  await box.click();
  await expect(page.getByText('Ausgeschaltet.')).toBeVisible();
  expect((await owner.request.delete('/api/admin/departments', { data: { id } })).ok()).toBe(true);
  await owner.close();
});

test('the team sees the published plan when the company wants it', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const [a, c] = [await createPerson(browser, 'Tina Team'), await createPerson(browser, 'Kurt Kollege')];
  const week = localDate(new Date(Date.now() + 7 * 86400_000));
  await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: c.id, date: week, start: '10:00', end: '14:00', breakMinutes: 0, location: 'office' } } });
  const monday = localDate(new Date(new Date(`${week}T12:00:00`).getTime() - ((new Date(`${week}T12:00:00`).getDay() + 6) % 7) * 86400_000));
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday, force: true, notify: false } })).ok()).toBe(true);
  const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 360, height: 740 } });
  const page = await ctx.newPage();
  await login(page, a.email);
  expect((await page.goto(`/app/dienstplan?w=${monday}`))!.status()).toBe(404);
  await page.goto(`/app/woche?d=${monday}`);
  await expect(page.getByRole('link', { name: 'Dienstplan des Teams' })).toHaveCount(0);

  const settings = await owner.newPage();
  await settings.goto('/admin/einstellungen');
  await settings.waitForLoadState('networkidle');
  const form = settings.locator('#dienstplan');
  await form.getByLabel('Mitarbeiter:innen sehen').selectOption('all');
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByRole('status')).toHaveText('Gespeichert.');

  await page.reload();
  await page.getByRole('link', { name: 'Dienstplan des Teams' }).click();
  await expect(page.getByTestId('team-roster').getByRole('listitem').filter({ hasText: 'Kurt Kollege' })).toContainText('10:00–14:00');
  expect((await owner.request.patch('/api/admin/org', { data: { teamRoster: 'off' } })).ok()).toBe(true);
  await ctx.close();
  await owner.close();
});

test('a shift for several days, and the week copied on', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const name = `Vera Vielplan ${Date.now() % 1e6}`;
  await createPerson(browser, name, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-04-05');
  await page.waitForLoadState('networkidle');
  const row = page.getByRole('row', { name: new RegExp(name) });
  await row.getByRole('button', { name: /^Schicht hinzufügen/ }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Beginn').fill('09:00');
  await sheet.getByLabel('Ende').fill('13:00');
  const more = sheet.getByRole('group', { name: 'Auch an diesen Tagen' });
  for (const d of ['Di 6.', 'Do 8.']) await more.getByRole('button', { name: d }).click();
  await expect(more.getByRole('button', { name: 'Di 6.' })).toHaveAttribute('aria-pressed', 'true');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(row.getByRole('button', { name: /09:00–13:00/ })).toHaveCount(3);

  await page.getByRole('button', { name: 'Weiter kopieren' }).click();
  await page.getByRole('dialog').getByLabel('In wie viele Wochen danach?').selectOption('2');
  await page.getByRole('dialog').getByRole('button', { name: 'Kopieren' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'in die nächsten 2 Wochen übernommen' })).toBeVisible();
  // on paper there is only the plan of the week
  await page.emulateMedia({ media: 'print' });
  const paper = page.getByTestId('print-plan');
  await expect(paper).toContainText('Dienstplan KW 14, 5.4.2027 – 11.4.2027');
  await expect(paper).toContainText('Entwurf: noch nicht alles veröffentlicht');
  await expect(paper.getByRole('row', { name: new RegExp(name) })).toContainText('09:00–13:00');
  await expect(page.getByRole('button', { name: 'Drucken' })).toBeHidden();
  await page.emulateMedia({ media: null });
  await expect(paper).toBeHidden();
  for (const w of ['2027-04-12', '2027-04-19']) {
    await page.goto(`/admin/dienstplan?w=${w}`);
    await expect(row.getByRole('button', { name: /09:00–13:00/ })).toHaveCount(3);
  }
  await owner.close();
});

test('a manager books planned days for somebody', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const { id } = await createPerson(browser, `Petra Plan ${Date.now() % 1e6}`, { startDate: '2025-12-01' });
  // two working days of a month that is over
  const last = new Date(new Date().getFullYear(), new Date().getMonth() - 1, 10, 12);
  const monday = new Date(last.getTime() - ((last.getDay() + 6) % 7) * 86400000);
  const day = (n: number) => new Date(monday.getTime() + n * 86400000).toLocaleDateString('sv');
  for (const n of [0, 1, 2]) expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: id, date: day(n), start: '08:00', end: '16:30', breakMinutes: 30, location: 'office' } } })).ok()).toBe(true);
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday: day(0), force: true } })).ok()).toBe(true);
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${id}?m=${day(0).slice(0, 7)}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('plan-line')).toHaveCount(3);
  await page.locator(`section[id="${day(0)}"]`).getByRole('button', { name: 'Wie geplant' }).click();
  await expect(page.locator(`section[id="${day(0)}"]`).getByTestId('plan-line')).toContainText('gebucht');
  await page.getByRole('button', { name: '2 geplante Tage übernehmen' }).click();
  await expect(page.getByTestId('plan-line').filter({ hasText: 'gebucht' })).toHaveCount(3);
  await expect(page.getByTestId('plan-adopt')).toHaveCount(0);
  await owner.close();
});

test('copying a week: the shift of somebody on leave becomes an open one', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const name = `Ulla Urlaub ${Date.now() % 1e6}`;
  const { id } = await createPerson(browser, name, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  const shift = await page.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: id, date: '2027-04-06', start: '07:15', end: '11:15', breakMinutes: 0, location: 'office' } } });
  expect(shift.ok()).toBeTruthy();
  const leave = await page.request.post('/api/absences', { data: { userId: id, dateFrom: '2027-04-13', dateTo: '2027-04-13', type: 'vacation' } });
  expect(leave.ok()).toBeTruthy();
  await page.goto('/admin/dienstplan?w=2027-04-12');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Vorwoche kopieren' }).click();
  await expect(page.getByText('1 ausgelassen, weil die Person abwesend ist.')).toBeVisible();
  await page.getByRole('button', { name: 'Als offene Schichten eintragen' }).click();
  await expect(page.getByText('dazu eine offene.')).toBeVisible();
  await expect(page.getByTestId('open-shifts').getByRole('button', { name: /07:15–11:15/ })).toHaveCount(1);
  await owner.close();
});

test('a person subscribes to the own shifts in the phone calendar', async ({ browser, page }) => {
  const name = `Karin Kalender ${Date.now() % 1e6}`;
  const { id, email } = await createPerson(browser, name, { startDate: '2025-12-01' });
  const owner = await ownerContext(browser);
  const day = localDate(new Date(Date.now() + 5 * 86_400_000));
  const monday = new Date(new Date(`${day}T12:00:00Z`).getTime() - ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) * 86_400_000).toISOString().slice(0, 10);
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: id, date: day, start: '08:00', end: '12:00', breakMinutes: 0 } } })).ok()).toBeTruthy();
  const published = await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday, force: true, notify: false } });
  expect(published.ok(), await published.text()).toBeTruthy();
  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, email);
  await page.goto('/app');
  await page.getByRole('link', { name: 'Schichten in den Handykalender' }).click();
  const card = page.getByTestId('calendar-link');
  await page.waitForLoadState('networkidle');
  await card.getByRole('button', { name: 'Link erstellen' }).click();
  await expect(card.getByRole('link', { name: 'Im Kalender abonnieren' })).toHaveAttribute('href', /^webcal:\/\/.*dienstplan\.ics\?k=/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await card.screenshot({ path: `${process.env.SHOT}/calendar.png` });
  const url = new URL(await card.getByLabel('Link zum Kalender').inputValue());
  const anybody = await browser.newContext({ extraHTTPHeaders: HEADERS });
  const file = await anybody.request.get(url.pathname + url.search);
  expect([file.status(), file.headers()['content-type']]).toEqual([200, 'text/calendar; charset=utf-8']);
  expect(await file.text()).toContain('BEGIN:VEVENT');
  await page.reload();
  await expect(card).toContainText('zuletzt abgerufen');
  page.on('dialog', (d) => d.accept());
  await page.waitForLoadState('networkidle');
  await card.getByRole('button', { name: 'Link sperren' }).click();
  await expect(card.getByRole('button', { name: 'Link erstellen' })).toBeVisible();
  expect((await anybody.request.get(url.pathname + url.search)).status()).toBe(404);
  await anybody.close();
  await owner.close();
});

test('under 18: the date of birth in the contract brings the stricter limits into the roster check', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const name = `Lena Lehrling ${Date.now() % 1e6}`;
  const { id } = await createPerson(browser, name, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  const birth = `${new Date().getFullYear() - 16}-01-01`;
  await page.getByLabel('Geburtsdatum (nur unter 18)').fill(birth);
  const saved = page.waitForResponse((r) => r.url().endsWith('/api/admin/users') && r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Speichern' }).first().click();
  expect((await saved).status()).toBe(200);
  await page.goto('/admin/dienstplan?w=2027-03-15');
  await page.waitForLoadState('networkidle');
  const row = page.getByRole('row', { name: new RegExp(name) });
  await expect(row).toContainText('unter 18');
  await row.getByRole('button', { name: /^Schicht hinzufügen: .*16\.3\.$/ }).click();
  const sheet = page.getByRole('dialog', { name: /Schicht planen/ });
  await sheet.getByLabel('Beginn').fill('17:00');
  await sheet.getByLabel('Ende').fill('21:00');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(row.getByRole('button', { name: /17:00–21:00/ })).toBeVisible();
  await page.getByRole('button', { name: 'AZG-Prüfung' }).click();
  await expect(page.getByText(/Unter 18: Arbeit zwischen 20:00 und 6:00 Uhr/)).toBeVisible();

  // the list the law asks for, on a phone
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/admin/mitarbeiter');
  await page.getByTestId('youth-hint').getByRole('link').click();
  const entry = page.getByTestId('youth').getByRole('listitem').filter({ hasText: name });
  await expect(entry).toContainText('Fehlt');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/jugend.png`, fullPage: true });
  await entry.getByRole('button', { name: `${name} bearbeiten` }).click();
  const form = page.getByRole('dialog', { name });
  await form.getByLabel('Wohnort', { exact: true }).fill('Hauptstraße 1, 4020 Linz');
  await form.getByLabel('Art der Beschäftigung').fill('Lehrling Einzelhandel');
  await form.getByLabel('Gesetzliche Vertretung', { exact: true }).fill('Maria und Karl Lehrling');
  await form.getByRole('button', { name: /^Gleicher Wohnort/ }).click();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/jugend-form.png` });
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form).toHaveCount(0);
  await expect(entry).toContainText('Wohnort der gesetzlichen Vertretung: Hauptstraße 1, 4020 Linz');
  await expect(entry).not.toContainText('Fehlt');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const list = await owner.request.get('/api/export/youth');
  expect(list.status()).toBe(200);
  if (process.env.SHOT) writeFileSync(`${process.env.SHOT}/jugend.pdf`, await list.body());
  expect((await readText(await list.body())).pages.join(' ')).toContain('Maria und Karl Lehrling');
  await owner.close();
});

async function readText(bytes: Buffer): Promise<{ pages: string[] }> {
  const { extractText } = await import('unpdf');
  return { pages: (await extractText(new Uint8Array(bytes), { mergePages: false })).text };
}

test('absence for somebody else: the end follows the beginning, recorded times are asked about', async ({ browser }) => {
  const name = `Nora Nachtrag ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2025-12-01', trackingStart: '2026-01-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  expect((await owner.request.post('/api/entries', { data: { userId: p.id, date: '2026-06-10', start: '08:00', end: '16:30', breakMinutes: 30, type: 'work', location: 'office' } })).ok()).toBe(true);
  const page = await owner.newPage();
  await page.goto('/admin/abwesenheiten');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Abwesenheit eintragen' }).click();
  await page.getByLabel('Für wen?').selectOption({ label: name });
  await page.getByLabel('Von').fill('2026-06-08');
  await expect(page.getByLabel('Bis')).toHaveValue('2026-06-08');
  await page.getByLabel('Bis').fill('2026-06-12');
  await page.getByRole('button', { name: 'Eintragen', exact: true }).click();
  await expect(page.getByTestId('absence-times')).toBeInViewport();
  await expect(page.getByTestId('absence-times')).toContainText('Schon Arbeitszeiten eingetragen: Mi, 10.6. Stimmt das Datum?');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/abwesend-zeiten.png` });
  await page.getByRole('button', { name: 'Trotzdem eintragen' }).click();
  await expect(page.getByText('Eingetragen: 5 Tage')).toBeVisible();
  // the days without times of a month are offered
  await page.goto(`/admin/mitarbeiter/${p.id}?m=2026-05`);
  await page.waitForLoadState('networkidle');
  await page.getByTestId('absence-gaps').getByRole('button').first().click();
  await expect(page.getByLabel('Von')).toHaveValue(/^2026-05-0/);
  if (process.env.SHOT) await page.getByTestId('absence-gaps').screenshot({ path: `${process.env.SHOT}/abwesend-tage.png` });
  await owner.close();
});

test('approving a month that nobody handed in: overtime is shown, violations are asked about', async ({ browser }) => {
  const name = `Olaf Ohneblick ${Date.now() % 1e6}`;
  const now = new Date();
  const first = new Date(Date.UTC(now.getFullYear(), now.getMonth() - 1, 1));
  const key = first.toISOString().slice(0, 7);
  const monday = new Date(first.getTime() + ((8 - first.getUTCDay()) % 7) * 86400_000).toISOString().slice(0, 10);
  const p = await createPerson(browser, name, { startDate: `${key}-01`, trackingStart: `${key}-01`, gleitzeit: false });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  expect((await owner.request.post('/api/entries', { data: { userId: p.id, date: monday, start: '06:00', end: '20:00', breakMinutes: 30, type: 'work', location: 'office' } })).ok()).toBe(true);
  const page = await owner.newPage();
  await page.goto('/admin/freigaben');
  await page.waitForLoadState('networkidle');
  const row = page.getByRole('listitem').filter({ hasText: name }).filter({ has: page.getByTestId('approve-period') });
  await expect(row.getByTestId('open-overtime')).toContainText(/Überstunden: \d+:\d\d h/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await row.screenshot({ path: `${process.env.SHOT}/freigabe-zeile.png` });
  await row.getByTestId('approve-period').click();
  const ask = page.getByTestId('approve-problems');
  await expect(ask).toContainText('12:00 h');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/freigabe-verstoss.png` });
  await ask.getByRole('button', { name: 'Trotzdem freigeben' }).click();
  // the days without times are the next question
  await expect(page.getByTestId('approve-gaps')).toBeVisible();
  await expect(ask).toHaveCount(0);
  await page.getByTestId('approve-gaps').getByRole('button', { name: 'Trotzdem freigeben' }).click();
  await expect(row).toHaveCount(0);
  await owner.close();
});

test('the plan names public holidays and who works on them', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const p = await createPerson(browser, `Fini Feiertag ${Date.now() % 1e6}`, { startDate: '2025-12-01' });
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date: '2027-05-06', start: '08:00', end: '14:00', breakMinutes: 0, location: 'office' } } })).ok()).toBe(true);
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-05-03');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /Do .*Christi Himmelfahrt/ }).click();
  await expect(page.getByRole('columnheader', { name: /Christi Himmelfahrt/ })).toBeVisible();
  await page.getByRole('button', { name: 'Weitere' }).click();
  await page.getByRole('button', { name: /AZG/ }).click();
  await expect(page.getByTestId('holiday-work')).toContainText('Do, 6.5. ist Christi Himmelfahrt: 1 Person ist eingeteilt.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/feiertag-plan.png`, fullPage: true });
  await page.setViewportSize({ width: 1200, height: 900 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/feiertag-plan-breit.png` });
  await owner.close();
});

test('one shift for several people, and the weeks after it published with one tap', async ({ browser }) => {
  const stamp = Date.now() % 1e6;
  const [a, b] = [`Paula Paar ${stamp}`, `Peter Paar ${stamp}`];
  await createPerson(browser, a, { startDate: '2025-12-01' });
  await createPerson(browser, b, { startDate: '2025-12-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const page = await owner.newPage();
  page.on('dialog', (d) => d.accept());
  await page.goto('/admin/dienstplan?w=2027-08-02');
  await page.waitForLoadState('networkidle');
  await page.getByRole('row', { name: new RegExp(a) }).getByRole('button', { name: /^Schicht hinzufügen/ }).first().click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Beginn').fill('09:00');
  await sheet.getByLabel('Ende').fill('13:00');
  await sheet.getByText('Auch für andere Personen').click();
  await sheet.getByRole('button', { name: b }).click();
  await expect(sheet.getByText('Auch für andere Personen (1)')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/schicht-mehrere.png` });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  for (const n of [a, b]) await expect(page.getByRole('row', { name: new RegExp(n) }).getByRole('button', { name: /09:00–13:00/ })).toHaveCount(1);
  await page.getByRole('button', { name: 'Weitere' }).click();
  await page.getByRole('button', { name: 'Weiter kopieren' }).click();
  await page.getByRole('dialog').getByLabel('In wie viele Wochen danach?').selectOption('2');
  await page.getByRole('dialog').getByRole('button', { name: /kopieren/i }).last().click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.getByTestId('publish-week').click();
  await page.getByRole('button', { name: /^Auch die 2 weiteren Wochen veröffentlichen \(KW 32, 33\)$/ }).click();
  await expect(page.getByRole('status').filter({ hasText: 'KW 32, 33' })).toContainText('KW 32, 33: 4 Schichten veröffentlicht.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/wochen-veroeffentlicht.png` });
  await page.goto('/admin/dienstplan?w=2027-08-16');
  await expect(page.getByTestId('publish-week')).toBeDisabled();
  await owner.close();
});

test('cost rates for everybody at once, and what overtime comes to', async ({ browser }) => {
  const name = `Kira Kosten ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2026-01-01', trackingStart: '2026-01-01', gleitzeit: false });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  expect((await owner.request.post('/api/entries', { data: { userId: p.id, date: '2026-02-03', start: '08:00', end: '19:00', breakMinutes: 60, type: 'work', location: 'office' } })).ok()).toBe(true);
  const page = await owner.newPage();
  await page.goto('/admin/kosten?m=2026-02');
  await page.getByTestId('unrated').getByRole('link', { name: 'Kostensätze eintragen' }).click();
  await page.waitForURL(/angaben\?satz=2026-02-01_2026-02-28$/);
  await page.waitForLoadState('networkidle');
  const rate = page.getByLabel(`Kostensatz von ${name} in Euro je Stunde`);
  await rate.fill('viel');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Bitte einen Betrag angeben, z. B. 28,50.')).toBeVisible();
  await rate.fill('30');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/kostensaetze.png` });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status')).toHaveText('1 Kostensatz gespeichert.');
  await expect(rate).toHaveCount(0);
  await page.goto('/admin/kosten?m=2026-02');
  await expect(page.getByTestId('overtime-cost')).toContainText(/Darin \d+:\d\d h Überstunden, mit Zuschlag etwa €\s?[\d.,]+/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/kosten-ueberstunden.png` });
  await owner.close();
});

test('company holiday: entered for the people chosen, taken back as a whole', async ({ browser }) => {
  await createPerson(browser, 'Berta Betriebsurlaub', { startDate: localDate(new Date()) });
  await createPerson(browser, 'Sandro Standoffen', { startDate: '2019-01-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const page = await owner.newPage();
  await page.goto('/admin/abwesenheiten');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Betriebsurlaub eintragen' }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Erster Tag').fill('2027-08-09');
  await form.getByLabel('Letzter Tag').fill('2027-08-13');
  const berta = form.getByRole('listitem').filter({ hasText: 'Berta Betriebsurlaub' });
  await expect(berta).toContainText('5 Tage, danach');
  await expect(form.getByRole('listitem').filter({ hasText: 'Sandro Standoffen' })).toContainText('5 Tage · Urlaubsstand noch nicht eingetragen');
  await expect(berta.getByRole('checkbox')).toBeChecked();
  // only her: everybody else is unticked
  for (const box of await form.getByTestId('holiday-people').getByRole('checkbox', { checked: true }).all().then((all) => all.reverse())) await box.uncheck();
  const save = form.getByRole('button', { name: /eintragen/i });
  await expect(save).toBeDisabled();
  await berta.getByRole('checkbox').check();
  await expect(save).toBeDisabled(); // not without the agreement
  await form.getByLabel(/ist mit den angehakten Personen vereinbart/).check();
  await expect(save).toHaveText('Für 1 Person eintragen');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await save.click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('status')).toContainText('Betriebsurlaub 9.8. – 13.8.2027 für 1 Person eingetragen.');
  await expect(page).toHaveURL(/m=2027-08/);
  await expect(page.getByTestId('absence-list')).toContainText('Berta Betriebsurlaub');
  const list = page.getByTestId('company-holidays');
  await expect(list).toContainText('9.8. – 13.8.2027 1 Person');

  await list.getByRole('button', { name: 'Betriebsurlaub 9.8. – 13.8.2027 zurücknehmen' }).click();
  await form.getByRole('button', { name: 'Zurücknehmen' }).click();
  await expect(form).toBeHidden();
  await expect(page.getByRole('status')).toHaveText('Betriebsurlaub für 1 Person zurückgenommen.');
  await expect(list).toBeHidden();
  await expect(page.getByTestId('absence-list')).not.toContainText('Berta Betriebsurlaub');
  await owner.close();
});

test('deputy: entered for a manager who is away, shown to whoever stands in, taken out again', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const { id } = await createPerson(browser, 'Moni Managerin', { startDate: '2026-01-01' });
  const paul = await createPerson(browser, 'Veit Vertreter', { startDate: '2026-01-01' });
  for (const x of [id, paul.id]) expect((await owner.request.patch('/api/admin/users', { data: { id: x, role: 'manager' } })).status()).toBe(200);
  const page = await owner.newPage();
  await page.goto('/admin/freigaben');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Vertretung eintragen', exact: true }).click();
  const form = page.getByRole('dialog');
  await form.getByLabel('Wer ist weg').selectOption({ label: 'Moni Managerin' });
  await expect(form.getByLabel('Wer vertritt').getByRole('option', { name: 'Moni Managerin' })).toHaveCount(0);
  await form.getByLabel('Wer vertritt').selectOption({ label: 'Veit Vertreter' });
  await form.getByLabel('Erster Tag').fill(today);
  await form.getByLabel('Letzter Tag').fill(today);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await form.getByRole('button', { name: 'Eintragen' }).click();
  await expect(form).toBeHidden();
  const entry = page.getByTestId('deputies').getByRole('listitem').filter({ hasText: 'Veit Vertreter für Moni Managerin' });
  await expect(entry).toContainText('läuft');
  const other = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 360, height: 740 } });
  const his = await other.newPage();
  await login(his, paul.email);
  for (const at of ['/admin/freigaben', '/admin/dienstplan', '/admin/mitteilungen', '/admin/abwesenheiten']) {
    await his.goto(at);
    await expect(his.getByTestId('stands-in')).toContainText('Du vertrittst Moni Managerin bis');
  }
  page.once('dialog', (d) => d.accept());
  await entry.getByRole('button', { name: /entfernen/ }).click();
  await expect(entry).toBeHidden();
  await his.goto('/admin/dienstplan');
  await expect(his.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(his.getByTestId('stands-in')).toBeHidden();
  await other.close();
  await owner.close();
});

test('giving a shift away: the person says so, the manager finds somebody or says no', async ({ browser, page }) => {
  const day = localDate(new Date(Date.now() + 2 * 86_400_000));
  const giver = await createPerson(browser, 'Gerda Geberin');
  await createPerson(browser, 'Niko Nehmer');
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const add = async (start: string, end: string) => {
    const r = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: giver.id, date: day, start, end, breakMinutes: 0 } } });
    expect(r.status(), await r.text()).toBe(200);
  };
  await add('08:00', '11:00');
  await add('13:00', '16:00');
  const monday = new Date(`${day}T12:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  const publish = await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday: monday.toISOString().slice(0, 10), force: true, notify: false } });
  expect(publish.status(), await publish.text()).toBe(200);

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, giver.email);
  page.on('dialog', (d) => d.accept());
  const at = (start: string) => page.getByRole('button', { name: new RegExp(`Schicht (abgeben|behalten): .* ${start}`) });
  for (const start of ['08:00', '13:00']) {
    await expect(at(start)).toContainText('Schicht abgeben');
    await at(start).click();
    await expect(at(start)).toHaveText('Schicht behalten');
  }
  await expect(page.getByTestId('handover').first()).toContainText('Bis jemand anderer eingeteilt ist, bleibt sie bei dir.');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  const admin = await owner.newPage();
  await admin.goto('/admin');
  const wish = (start: string) => admin.getByTestId('handovers').getByRole('listitem').filter({ hasText: 'Gerda Geberin' }).filter({ hasText: start });
  await expect(wish('08:00')).toBeVisible();
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  admin.once('dialog', (d) => d.accept());
  await wish('08:00').getByRole('button', { name: /ablehnen/ }).click();
  await expect(admin.getByText('Die Schicht bleibt bei Gerda Geberin.')).toBeVisible();
  await expect(wish('08:00')).toHaveCount(0);
  await wish('13:00').getByRole('link', { name: 'Ersatz finden' }).click();
  await expect(admin.getByRole('dialog')).toContainText('bisher Gerda Geberin (möchte abgeben)');
  admin.once('dialog', (d) => d.accept());
  await admin.getByRole('button', { name: 'Niko Nehmer einteilen' }).click();
  await expect(admin.getByText(/Niko Nehmer übernimmt die Schicht/)).toBeVisible();

  await page.goto(`/app/woche?d=${day}`);
  await expect(page.getByTestId('plan-line')).toHaveCount(1);
  await expect(page.getByTestId('handover')).toContainText('Abgeben geht hier leider nicht.');
  await owner.close();
});

test('swapping shifts: one asks, the other agrees, the manager lets it happen', async ({ browser, page }) => {
  const soon = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const [one, two] = [soon(2), soon(4)];
  const asker = await createPerson(browser, 'Tina Tausch');
  const other = await createPerson(browser, 'Willi Wechsel');
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const set = async (data: object) => expect((await owner.request.patch('/api/admin/org', { data })).ok()).toBe(true);
  await set({ teamRoster: 'all' });
  const mondays = new Set<string>();
  for (const [userId, date, start, end] of [[asker.id, one, '08:00', '12:00'], [other.id, two, '13:00', '17:00']]) {
    const r = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId, date, start, end, breakMinutes: 0 } } });
    expect(r.status(), await r.text()).toBe(200);
    const monday = new Date(`${date}T12:00:00Z`);
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    mondays.add(monday.toISOString().slice(0, 10));
  }
  for (const monday of mondays) expect((await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday, force: true, notify: false } })).status()).toBe(200);

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, asker.email);
  await page.getByRole('button', { name: /^Schicht tauschen: / }).click();
  const sheet = page.getByRole('dialog', { name: 'Schicht tauschen' });
  const option = sheet.getByTestId('swap-option').filter({ hasText: 'Willi Wechsel' });
  await expect(option).toContainText('13:00–17:00');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/swap-choose.png` });
  await option.getByRole('button', { name: /Fragen/ }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId('swap')).toContainText('Tausch angefragt: Willi Wechsel');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/swap-asked.png`, fullPage: true });

  const theirs = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const phone = await theirs.newPage();
  await login(phone, other.email);
  const question = phone.getByTestId('swap-question');
  await expect(question).toContainText('Tina Tausch möchte mit dir tauschen.');
  if (process.env.SHOT) await phone.screenshot({ path: `${process.env.SHOT}/swap-question.png` });
  await question.getByRole('button', { name: 'Ja, tauschen' }).click();
  await expect(question).toContainText('Jetzt entscheidet noch eure Führungskraft.');

  const admin = await owner.newPage();
  await admin.goto('/admin');
  const wish = admin.getByTestId('swaps').getByRole('listitem').filter({ hasText: 'Tina Tausch' });
  await expect(wish).toContainText('von Willi Wechsel zu Tina Tausch');
  await wish.scrollIntoViewIfNeeded();
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/swap-admin.png` });
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await wish.getByRole('button', { name: /freigeben/ }).click();
  await expect(admin.getByText('Tina Tausch und Willi Wechsel haben getauscht, der Dienstplan ist angepasst.')).toBeVisible();

  await page.goto(`/app/woche?d=${two}`);
  await expect(page.getByTestId('plan-line').filter({ hasText: '13:00 – 17:00' })).toHaveCount(1);
  await expect(page.getByRole('button', { name: /^Schicht tauschen: / })).toBeVisible();
  await phone.goto(`/app/woche?d=${one}`);
  await expect(phone.getByTestId('plan-line').filter({ hasText: '08:00 – 12:00' })).toHaveCount(1);
  await set({ teamRoster: 'off' });
  await theirs.close();
  await owner.close();
});

test('old vacation: the person sees it, the manager reminds them, and it stays on record that it was read', async ({ browser, page }) => {
  const year = new Date().getFullYear();
  const person = await createPerson(browser, 'Ute Urlaubsreich');
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const start = await owner.request.post('/api/admin/vacation', { data: { userId: person.id, kind: 'start', date: `${year}-01-01`, days: 57 } });
  expect(start.status(), await start.text()).toBe(201);

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, person.email);
  await page.goto('/app/abwesenheiten');
  await expect(page.getByTestId('vacation-old')).toContainText(`Davon aus ${year - 2} oder früher: 7 Tage.`);

  const admin = await owner.newPage();
  await admin.goto('/admin');
  await expect(admin.getByTestId('old-vacation-hint')).toContainText('Ute Urlaubsreich');
  await admin.getByTestId('old-vacation-hint').getByRole('link', { name: 'Ansehen' }).click();
  const row = admin.getByTestId('old-vacation').getByRole('listitem').filter({ hasText: 'Ute Urlaubsreich' });
  await expect(row).toContainText('Noch kein Hinweis');
  await row.getByRole('checkbox').check(); // in the last days of the year it is not ticked by itself
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  for (const other of await admin.getByTestId('old-vacation').getByRole('listitem').filter({ hasNotText: 'Ute Urlaubsreich' }).getByRole('checkbox').all()) await other.uncheck();
  await admin.getByRole('button', { name: 'Ute Urlaubsreich hinweisen' }).click();
  await expect(admin.getByText('Hinweis gesendet: Ute Urlaubsreich.')).toBeVisible();
  await expect(row).toContainText('noch nicht gelesen');
  await expect(row.getByRole('checkbox')).not.toBeChecked();

  await page.goto('/app');
  await expect(page.getByTestId('notice')).toContainText('Bitte nimm deinen alten Urlaub');
  await page.getByRole('button', { name: /^Ganz lesen/ }).click();
  await page.getByRole('button', { name: /^Gelesen/ }).click();
  await expect(page.getByTestId('notice')).toHaveCount(0);

  await admin.goto(`/admin/mitarbeiter/${person.id}?tab=urlaub`);
  await expect(admin.getByTestId('vacation-reminders')).toContainText(`7 Tage aus ${year - 2} oder früher`);
  await expect(admin.getByTestId('vacation-reminders')).toContainText('gelesen am');

  // or by itself
  await admin.goto('/admin/einstellungen#erinnerung');
  await admin.waitForLoadState('networkidle');
  const card = admin.locator('#erinnerung');
  const byItself = card.getByRole('checkbox', { name: /^An alten Urlaub erinnern/ });
  await byItself.check();
  await expect(card.getByText('Eingeschaltet.')).toBeVisible();
  if (process.env.SHOT) await card.screenshot({ path: `${process.env.SHOT}/urlaub-automatisch.png` });
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await admin.reload();
  await expect(byItself).toBeChecked();
  await expect(card.getByRole('checkbox', { name: /^Per E-Mail an offene Zeiten/ })).not.toBeChecked();
  expect((await owner.request.patch('/api/admin/org', { data: { autoVacation: false } })).status()).toBe(200);
  await owner.close();
});

test('overtime: settled by a rule, decided otherwise for one month, corrected by hand, and the person sees it', async ({ browser, page }) => {
  const now = new Date();
  const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1));
  const m = first.toISOString().slice(0, 7);
  const p = await createPerson(browser, `Ute Stunden ${Date.now() % 1e6}`, { gleitzeit: false, startDate: `${m}-01`, trackingStart: `${m}-01` });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const admin = await owner.newPage();
  // three days of ten hours in a full week without holidays: six hours of overtime
  const monday = new Date(first.getTime() + ((8 - first.getUTCDay()) % 7) * 864e5 + 7 * 864e5);
  for (const n of [0, 1, 2]) {
    const date = new Date(monday.getTime() + n * 864e5).toISOString().slice(0, 10);
    const res = await owner.request.post('/api/entries', { data: { userId: p.id, date, start: '08:00', end: '18:30', breakMinutes: 30 } });
    expect(res.ok(), await res.text()).toBe(true);
  }

  await admin.goto('/admin/einstellungen#ueberstunden');
  await admin.waitForLoadState('networkidle');
  const card = admin.locator('#ueberstunden');
  await card.getByLabel('Überstunden am Monatsende').selectOption('on');
  await card.getByLabel('Gilt ab').fill(m);
  await card.getByLabel('Für 50-%-Stunden (%)').fill('viel');
  await card.getByRole('button', { name: 'Speichern' }).click();
  await expect(card.getByText('Bitte die Zuschläge in Prozent angeben')).toBeVisible();
  await card.getByLabel('Für 50-%-Stunden (%)').fill('50');
  await card.getByRole('button', { name: 'Speichern' }).click();
  await expect(card.getByText('Gespeichert.')).toBeVisible();
  const fits = async (pg: Page) => expect(await pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await fits(admin);

  await admin.goto(`/admin/mitarbeiter/${p.id}?m=${m}`);
  await admin.waitForLoadState('networkidle');
  const lines = admin.getByTestId('settlement');
  await expect(lines).toContainText('Überstunden, werden ausbezahlt6:00 h');
  await admin.getByTestId('decide-overtime').click();
  const sheet = admin.getByRole('dialog');
  await sheet.getByLabel('Aufteilen').check();
  await sheet.getByLabel('Überstunden 50 % auszahlen').fill('7');
  await sheet.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(sheet.getByRole('alert')).toContainText('zwischen 0 und 6');
  await sheet.getByLabel('Überstunden 50 % auszahlen').fill('4');
  await sheet.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(sheet).toHaveCount(0);
  await expect(lines).toContainText('Überstunden, werden ausbezahlt4:00 h');
  await expect(lines).toContainText('Als Zeit am Konto2:00 h');
  await expect(lines).toContainText(/Zuschlag als Zeit\+\s?1:00 h/);

  await admin.getByText('Zeitkonto korrigieren oder Guthaben auszahlen').click();
  await admin.getByLabel('Stunden (+ oder −)').fill('-1:30');
  await admin.getByRole('button', { name: 'Am Zeitkonto eintragen' }).click();
  await expect(admin.getByText('Bitte einen Grund angeben.')).toBeVisible();
  await admin.getByLabel('Grund', { exact: true }).fill('Stand laut alter Liste');
  await admin.getByRole('button', { name: 'Am Zeitkonto eintragen' }).click();
  await expect(admin.getByTestId('account-bookings')).toContainText('Stand laut alter Liste');
  await fits(admin);

  await admin.goto(`/admin/export?m=${m}`);
  await expect(admin.getByRole('row').filter({ hasText: 'Ute Stunden' }).locator('[data-label="Auszahlen"]').first()).toContainText('4:00 h');
  await fits(admin);
  const csv = await (await owner.request.get(`/api/export/payroll?year=${m.slice(0, 4)}&month=${Number(m.slice(5))}&format=csv`)).text();
  expect(csv.split('\n').filter((l) => l.includes('Ute Stunden') && l.includes(';1100;'))[0]).toContain(';4;');

  await page.setViewportSize({ width: 360, height: 740 });
  await login(page, p.email);
  await page.goto(`/app/monat?m=${m}`);
  await expect(page.getByTestId('settlement')).toContainText('Überstunden, werden ausbezahlt4:00 h');
  await expect(page.getByTestId('settlement')).toContainText('Korrektur: Stand laut alter Liste');
  await fits(page);
  expect((await owner.request.patch('/api/admin/org', { data: { overtimeAccount: null } })).status()).toBe(200);
  await owner.close();
});

test('work on public holidays: paid by a setting, with an exception for one person', async ({ browser }) => {
  const year = Number(today.slice(0, 4));
  const holiday = [year - 1, year].flatMap((y) => statutoryHolidaysAT(y)).map((h) => h.date).filter((d) => d < today && ![0, 6].includes(new Date(d).getUTCDay())).sort().at(-1)!;
  const p = await createPerson(browser, 'Fanny Feiertag', { trackingStart: holiday });
  const fits = async (pg: Page) => expect(await pg.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const page = await owner.newPage();
  await page.goto('/admin/einstellungen#feiertage');
  await page.waitForLoadState('networkidle');
  const card = page.locator('#feiertage');
  await card.getByLabel('Gearbeitete Stunden an Feiertagen').selectOption({ label: 'Auszahlen' });
  await card.getByLabel('Gilt ab').fill('');
  await card.getByRole('button', { name: 'Speichern' }).click();
  await expect(card.getByRole('status')).toContainText('Bitte angeben, ab welchem Monat');
  await card.getByLabel('Gilt ab').fill(today.slice(0, 7));
  await card.getByRole('button', { name: 'Speichern' }).click();
  await expect(card.getByRole('status')).toHaveText('Gespeichert.');
  if (process.env.SHOT) await card.screenshot({ path: `${process.env.SHOT}/feiertag-einstellung.png` });
  await fits(page);
  // what the person and payroll see of eight hours on a holiday worth 7:42 h
  expect((await owner.request.patch('/api/admin/org', { data: { holidayPayFrom: holiday.slice(0, 7) } })).status()).toBe(200);
  expect((await owner.request.post('/api/entries', { data: { userId: p.id, date: holiday, start: '08:00', end: '16:30', breakMinutes: 30 } })).ok()).toBeTruthy();
  const own = await browser.newContext({ viewport: { width: 360, height: 740 } });
  const mine = await own.newPage();
  await login(mine, p.email);
  await mine.goto(`/app/monat?m=${holiday.slice(0, 7)}`);
  await expect(mine.locator(`[id="${holiday}"]`)).toContainText('Ausbezahlt 7:42 h');
  if (process.env.SHOT) await mine.locator(`[id="${holiday}"]`).screenshot({ path: `${process.env.SHOT}/feiertag-tag.png` });
  await fits(mine);
  await own.close();
  await page.goto(`/admin/export?m=${holiday.slice(0, 7)}`);
  const row = page.getByRole('row').filter({ hasText: 'Fanny Feiertag' });
  await expect(row.locator('[data-label="Auszahlen"], [data-label="Feiertagsarbeit"]')).toHaveText('7:42 h');
  await expect(row.locator('[data-label="Normal"]')).toHaveText('0:18 h');
  if (process.env.SHOT) await row.screenshot({ path: `${process.env.SHOT}/feiertag-export.png` });
  await fits(page);
  await page.goto(`/admin/mitarbeiter/${p.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Arbeit an Feiertagen').selectOption({ label: 'Am Zeitkonto gutschreiben' });
  // the hours of the holiday go back to the account, which is asked first
  let asked = '';
  page.once('dialog', (d) => ((asked = d.message()), d.accept()));
  const saved = page.waitForResponse((r) => r.request().method() === 'PATCH');
  await page.getByRole('button', { name: 'Speichern', exact: true }).first().click();
  const answer = await saved;
  expect(answer.status(), await answer.text()).toBe(200);
  expect(asked).toContain('Das Zeitkonto von Fanny Feiertag');
  await page.reload();
  await expect(page.getByLabel('Arbeit an Feiertagen')).toHaveValue('time');
  await fits(page);
  expect((await owner.request.patch('/api/admin/org', { data: { holidayPayFrom: null } })).status()).toBe(200);
  await owner.close();
});

test('requests: time off in lieu shows the account, a refusal has a reason', async ({ browser }) => {
  const who = await createPerson(browser, 'Zora Zeitausgleich', { trackingStart: today, openingBalanceMinutes: 600 });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const page = await ctx.newPage();
  await login(page, who.email);
  await page.goto('/app/abwesenheiten');
  await page.waitForLoadState('networkidle');
  const form = page.locator('form').filter({ has: page.getByLabel('Art') });
  await form.getByLabel('Art').selectOption('time_comp');
  await expect(page.getByTestId('time-off-account')).toHaveText(/^Zeitkonto mit Stand \d+\.\d+\.\d{4}: 10:00 h\.$/);
  await form.getByLabel('Von').fill('2027-03-01'); // a Monday without a holiday
  await form.getByLabel('Bis').fill('2027-03-01');
  await form.getByRole('button', { name: 'Beantragen' }).click();
  await expect(form.getByRole('status')).toContainText('danach bleiben 2:18 h am Zeitkonto.');

  const boss = await ownerContext(browser, { width: 360, height: 780 });
  const admin = await boss.newPage();
  await admin.goto('/admin/freigaben');
  await admin.waitForLoadState('networkidle');
  const row = admin.locator('li').filter({ hasText: 'Zora Zeitausgleich ·' }).filter({ has: admin.getByRole('button', { name: 'Genehmigen' }) });
  await expect(row).toContainText('Es bleiben 2:18 h.');
  await row.getByRole('button', { name: 'Ablehnen' }).click();
  const sheet = admin.getByRole('dialog', { name: 'Antrag ablehnen' });
  await expect(sheet.getByLabel('Grund (sieht die Person, auch am Tablet)')).toBeFocused();
  await sheet.getByLabel('Grund (sieht die Person, auch am Tablet)').fill('An dem Tag ist Inventur');
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await sheet.getByRole('button', { name: 'Ablehnen' }).click();
  await expect(row).toHaveCount(0);

  await page.reload();
  await expect(page.getByText('Grund: An dem Tag ist Inventur')).toBeVisible();
  await boss.close();
  await ctx.close();
});

test('several days are entered in one go, by the person and from a paper sheet by the manager', async ({ browser }) => {
  const key = localDate(new Date(new Date(`${today.slice(0, 7)}-01T12:00:00Z`).getTime() - 86400_000)).slice(0, 7);
  const who = await createPerson(browser, 'Theo Mehrtage', { trackingStart: null });
  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const page = await ctx.newPage();
  await login(page, who.email);
  await page.goto(`/app/monat?m=${key}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Mehrere Tage eintragen' }).click();
  const sheet = page.getByRole('dialog', { name: 'Mehrere Tage eintragen' });
  const rows = sheet.getByTestId('fill-row');
  const count = await rows.count();
  expect(count).toBeGreaterThan(15);
  await sheet.getByLabel('Beginn, alle Tage').fill('08:00');
  await sheet.getByLabel('Ende, alle Tage').fill('16:30');
  await sheet.getByLabel('Pause (min), alle Tage').fill('30');
  await sheet.getByRole('button', { name: 'In alle Tage übernehmen' }).click();
  await expect(rows.first()).toContainText('8:00 h');
  // half days, as on 24 and 31 December, are left to the person
  for (const half of await rows.filter({ hasText: 'halber Tag' }).all()) {
    await half.getByLabel(/^Beginn/).fill('08:00');
    await half.getByLabel(/^Ende/).fill('12:00');
  }
  // the last day stays open, the second one was shorter
  await rows.last().getByRole('button', { name: /leeren$/ }).click();
  await rows.nth(1).getByLabel(/^Ende/).fill('12:00');
  await rows.nth(1).getByLabel(/^Pause/).fill('');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await sheet.getByRole('button', { name: `${count - 1} Tage eintragen` }).click();
  await expect(sheet).toHaveCount(0);
  await expect(page.getByTestId('open-days').getByRole('button')).toHaveCount(1);
  await expect(page.getByRole('button', { name: 'Mehrere Tage eintragen' })).toHaveCount(0);
  await ctx.close();

  const paper = await createPerson(browser, 'Paula Papier', { trackingStart: null });
  const boss = await ownerContext(browser, { width: 1280, height: 900 });
  const admin = await boss.newPage();
  await admin.goto(`/admin/mitarbeiter/${paper.id}?m=${key}`);
  await admin.waitForLoadState('networkidle');
  await admin.getByRole('button', { name: 'Mehrere Tage eintragen' }).click();
  const form = admin.getByRole('dialog', { name: 'Mehrere Tage eintragen' });
  await form.getByTestId('fill-row').first().getByLabel(/^Beginn/).fill('07:00');
  await form.getByRole('button', { name: '1 Tag eintragen' }).click();
  await expect(form.getByRole('alert')).toContainText('Beginn oder Ende fehlt.');
  await expect(form.getByTestId('fill-row').first().getByLabel(/^Ende/)).toBeFocused();
  await form.getByTestId('fill-row').first().getByLabel(/^Ende/).fill('11:00');
  await form.getByRole('button', { name: '1 Tag eintragen' }).click();
  await expect(form).toHaveCount(0);
  await expect(admin.getByText('07:00 – 11:00')).toBeVisible();
  await boss.close();
});

test('changing the project while the clock runs books the time before under the old one', async ({ page, context, browser }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const p = await createPerson(browser, 'Pia Projektwechsel');
  await login(page, p.email);
  expect((await context.request.post('/api/timer', { data: { action: 'start', at: hoursAgo(2) } })).status()).toBe(200);
  await page.reload();
  await page.waitForLoadState('networkidle');
  const project = page.getByLabel('Projekt / Kostenstelle');
  const first = await project.locator('option').nth(1).getAttribute('value');
  await project.selectOption(first!);
  const ask = page.getByTestId('timer-change');
  await expect(ask).toContainText('Ab wann gilt das?');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/wechsel.png` });
  // a note typed now is about the new project, and leaving its field changes nothing yet
  const note = page.getByPlaceholder('Notiz (optional)');
  await note.fill('Montage');
  await note.blur();
  await page.waitForTimeout(500);
  await expect(project).toHaveValue(first!);
  await ask.getByRole('button', { name: 'Ab jetzt' }).click();
  await expect(ask).toHaveCount(0);
  await expect(note).toHaveValue('Montage');
  await expect.poll(async () => ((await (await context.request.get('/api/timer')).json()) as { projectId: string | null }).projectId).toBe(first);
  const booked = await entriesOf(context.request);
  expect(booked).toHaveLength(1);
  expect(new Date(booked[0].end_at!).getTime() - new Date(booked[0].start_at!).getTime()).toBeGreaterThan(110 * 60_000);
  expect(booked[0].note).toBeNull();
});

test('clocking out right after picking a project is stored at once, however slow the connection is', async ({ page, context, browser }) => {
  const p = await createPerson(browser, 'Leo Langsam');
  await login(page, p.email);
  expect((await context.request.post('/api/timer', { data: { action: 'start', at: hoursAgo(2) } })).status()).toBe(200);
  await page.reload();
  await page.waitForLoadState('networkidle');
  let release = () => {};
  const held = new Promise<void>((done) => (release = done));
  await page.route('**/api/timer', async (route) => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  const project = page.getByLabel('Projekt / Kostenstelle');
  await project.selectOption({ index: 1 });
  await page.getByTestId('timer-stop').click();
  const waiting = () => page.evaluate(() => (JSON.parse(localStorage.getItem('zt:queue:v2') ?? '{}').pending ?? []).map((i: { body: { action: string } }) => i.body.action));
  expect(await waiting()).toEqual(['update', 'stop']);
  release();
  await expect(page.getByTestId('timer-start')).toBeEnabled();
  await expect.poll(waiting).toEqual([]);
  expect(await entriesOf(context.request)).toHaveLength(1);
});

test('a forgotten clock is booked as planned with one tap', async ({ page, context, browser }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const p = await createPerson(browser, 'Gustl Geplant');
  const start = hoursAgo(20);
  const wall = (ms: number) => new Date(ms).toLocaleTimeString('de-AT', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Vienna' });
  const at = new Date(start).getTime();
  const date = localDate(new Date(at));
  const owner = await ownerContext(browser);
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date, start: wall(at), end: wall(at + 6 * 3600_000), breakMinutes: 30, location: 'office' } } })).ok()).toBe(true);
  const day = new Date(`${date}T12:00:00Z`);
  const monday = localDate(new Date(day.getTime() - ((day.getUTCDay() + 6) % 7) * 86400_000));
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday, force: true } })).ok()).toBe(true);
  await login(page, p.email);
  expect((await context.request.post('/api/timer', { data: { action: 'start', at: start } })).status()).toBe(200);
  await page.reload();
  const card = page.getByTestId('timer-forgotten');
  await expect(card.getByTestId('stop-as-planned')).toHaveText(`Wie geplant: ${wall(at + 6 * 3600_000)}, Pause 30 min`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await card.screenshot({ path: `${process.env.SHOT}/wiegeplant.png` });
  // whoever leads the team gets the same suggestion
  const team = await owner.newPage();
  await team.goto('/admin');
  const row = team.getByTestId('to-clear').getByRole('listitem').filter({ hasText: 'Gustl Geplant' });
  await row.getByRole('button', { name: 'Ende eintragen' }).click();
  await expect(row.getByLabel('Arbeitsende (laut Plan)')).toHaveValue(wall(at + 6 * 3600_000));
  await card.getByTestId('stop-as-planned').click();
  await expect(page.getByTestId('timer-start')).toBeVisible();
  const booked = (await entriesOf(context.request)) as Array<{ start_at: string | null; end_at: string | null }>;
  expect(booked).toHaveLength(1);
  await owner.close();
});

test('month end: the steps, and days without times are named before the month is approved', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const first = new Date(Date.UTC(new Date().getFullYear(), new Date().getMonth() - 1, 1));
  const key = first.toISOString().slice(0, 7);
  const { id } = await createPerson(browser, 'Lea Luecke', { startDate: `${key}-01`, trackingStart: `${key}-01` });
  const page = await owner.newPage();
  await page.goto('/admin');
  const steps = page.getByTestId('month-end');
  await expect(steps).toContainText('Fehlende Zeiten und Anträge klären');
  await expect(steps).toContainText('An die Lohnverrechnung senden');
  if (process.env.SHOT) await steps.screenshot({ path: `${process.env.SHOT}/monatsende.png` });
  await steps.getByRole('link', { name: /klären/ }).click();
  await expect(page).toHaveURL(new RegExp(`m=${key}#klaeren`));
  await expect(page.getByTestId('to-clear')).toContainText('Lea Luecke');
  await page.goto(`/admin/mitarbeiter/${id}?m=${key}`);
  await page.waitForLoadState('networkidle');
  await page.getByTestId('approve-period').click();
  const ask = page.getByTestId('approve-gaps');
  await expect(ask).toContainText('fehlen Zeiten oder eine Abwesenheit');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/luecken.png` });
  await expect(ask.getByRole('link', { name: 'Zeiten nachtragen' })).toHaveAttribute('href', new RegExp(`m=${key}#${key}-`));
  await ask.getByRole('button', { name: 'Trotzdem freigeben' }).click();
  await expect(page.getByText('Freigegeben', { exact: true })).toBeVisible();
  await owner.close();
});

test('a short Friday is entered for a person and has to make up the week', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  await page.goto('/admin/mitarbeiter/neu');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Name', { exact: true }).fill(`Franz Freitag ${Date.now() % 1e6}`);
  // somebody new: only what every contract has, the rest is one tap away and opens by itself when it is wrong
  await expect(page.getByLabel('Zeitkonto-Startsaldo (Stunden)')).toBeHidden();
  await page.getByText(/^Weitere Angaben \(Zeiterfassung/).click();
  await page.getByLabel('Zeitkonto-Startsaldo (Stunden)').fill('viel');
  await page.getByText(/^Weitere Angaben \(Zeiterfassung/).click();
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await expect(page.getByLabel('Zeitkonto-Startsaldo (Stunden)')).toBeFocused();
  await page.getByLabel('Zeitkonto-Startsaldo (Stunden)').fill('0');
  // the browser itself refuses this one, and can only say so where the field is to be seen
  const cost = page.getByLabel('Kostensatz je Stunde (EUR)');
  await cost.fill('-1');
  await page.getByText(/^Weitere Angaben \(Zeiterfassung/).click();
  await expect(cost).toBeHidden();
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await expect(cost).toBeVisible();
  await cost.fill('');
  await page.getByLabel('Wochenstunden laut Vertrag').fill('38,5');
  await page.getByLabel(/Die Tage sind verschieden lang/).check();
  const days = page.getByTestId('e-days');
  await expect(days.getByLabel('Mo')).toHaveValue('8,5');
  await expect(days.getByLabel('Fr')).toHaveValue('4,5');
  await days.getByLabel('Fr').fill('5');
  await expect(page.getByText('Zusammen 39:00 h, in der Woche sind es 38:30 h')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/tagstunden.png`, fullPage: true });
  await page.getByRole('button', { name: 'Fr auf 4:30 h setzen' }).click();
  await expect(days.getByLabel('Fr')).toHaveValue('4,5');
  await page.locator('form').getByRole('button', { name: /anlegen|einladen|speichern/i }).last().click();
  await expect(page).not.toHaveURL(/neu$/);
  await owner.close();
});

test('objects come from a list, with a price for the month and the hours planned for it', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  const tag = `R${Date.now() % 1e6}`;
  const now = new Date();
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 10)).toISOString().slice(0, 10);
  const { id } = await createPerson(browser, `Rosa Rein ${tag}`, { startDate: '2024-01-01', trackingStart: '2024-01-01' });
  await page.goto('/admin/projekte');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Mehrere auf einmal' }).click();
  await page.getByLabel('Liste aus Excel').fill(`Nr.\tObjekt\tKunde\tStunden/Monat\tPauschale\n${tag}-1\tOrdination ${tag}\tDr. Moser\t3\t640\n${tag}-2\tKanzlei ${tag}\tHuber KG\tviel\t980`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('project-list-summary')).toHaveText('1 Projekt neu, 1 unklar, bitte oben in der Liste ausbessern');
  await expect(page.getByText('Stunden pro Monat unklar („viel“)')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/objekte-liste.png` });
  await page.getByRole('button', { name: '1 Projekt anlegen' }).click();
  // what was unclear is not lost: put right, it is created as well
  await expect(page.getByTestId('project-list-summary')).toHaveText('1 Projekt angelegt, 1 unklar, bitte oben in der Liste ausbessern');
  const pasted = page.getByLabel('Liste aus Excel');
  await pasted.fill((await pasted.inputValue()).replace('viel', '8'));
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('project-list-summary')).toHaveText('1 Projekt neu, 1 schon da');
  await page.getByRole('button', { name: '1 Projekt anlegen' }).click();
  await expect(pasted).toHaveCount(0);
  const row = page.getByRole('row').filter({ hasText: `Ordination ${tag}` });
  await expect(row).toContainText('640,00 € im Monat');
  await page.getByRole('button', { name: `Ordination ${tag} bearbeiten` }).click();
  await expect(page.getByLabel('Kürzel')).toBeFocused();
  await expect(page.getByLabel('Kürzel')).toBeInViewport();
  await expect(page.getByLabel('Abrechnung')).toHaveValue('month');
  await expect(page.getByLabel('Pauschale im Monat netto (€)')).toHaveValue('640');
  await page.getByLabel('Kalkulierte Stunden im Monat').fill('2,5');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/objekt.png` });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(row).toContainText('von 2:30 h kalkuliert');
  const href = (await row.getByRole('link').getAttribute('href'))!;
  expect((await owner.request.post('/api/entries', { data: { userId: id, date: day, start: '08:00', end: '12:00', breakMinutes: 0, projectId: href.split('/').pop() } })).status()).toBe(201);
  await page.reload();
  await expect(row).toContainText('1:30 h mehr als kalkuliert');
  const costly = page.getByTestId('costly-projects');
  await expect(costly).toContainText('mehr gekostet als gedacht');
  if (process.env.SHOT) await costly.screenshot({ path: `${process.env.SHOT}/teuer.png` });
  const [told, other] = await Promise.all([row.getByText('1:30 h mehr als kalkuliert'), row.getByText('von 2:30 h kalkuliert')].map(async (x) => (await x.boundingBox())!));
  expect(told.x + told.width).toBeLessThanOrEqual(other.x);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/objekte.png`, fullPage: true });
  const last = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)).toISOString().slice(0, 10);
  await page.goto(`${href}?von=${last.slice(0, 7)}-01&bis=${last}`);
  await expect(page.getByText('1:30 h mehr gebraucht')).toBeVisible();
  await expect(page.getByText('640,00 € im Monat')).toBeVisible();
  await page.goto(`${href}?von=${last.slice(0, 7)}-02&bis=${last}`);
  await expect(page.getByText('Die Pauschale gilt für ganze Monate.')).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/objekt-seite.png`, fullPage: true });
  await owner.close();
});

test('the roster by project names where nobody comes, and a tap looks for somebody', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  const tag = `W${Date.now() % 1e6}`;
  const { id } = await createPerson(browser, `Ines Insel ${tag}`, { startDate: '2024-01-01' });
  const project = (await (await owner.request.post('/api/admin/projects', { data: { code: tag, name: `Schule ${tag}`, customer: 'Gemeinde', plannedMinutes: 1300 } })).json()).project.id;
  const at = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const ahead = 35 + ((8 - new Date().getUTCDay()) % 7); // a Monday in five weeks
  const monday = at(ahead);
  await page.goto(`/admin/dienstplan/projekte?w=${monday}`);
  const row = page.getByTestId('project-week').filter({ hasText: `Schule ${tag}` });
  await expect(row).toContainText('In dieser Woche ist niemand eingeteilt.');
  const shift = { userId: id, date: monday, also: [at(ahead + 1)], start: '06:00', end: '09:00', breakMinutes: 0, location: 'field', projectId: project };
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift } })).ok()).toBe(true);
  expect((await owner.request.post('/api/absences', { data: { userId: id, type: 'sick', dateFrom: monday, dateTo: monday } })).ok()).toBe(true);
  await page.goto(`/admin/dienstplan?w=${monday}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Weitere' }).click();
  await page.getByRole('link', { name: 'Nach Projekt' }).click();
  await expect(row).toContainText(`Ines Insel ${tag} fällt aus`);
  await expect(row).toContainText('3:00 h');
  await expect(row).toContainText('rund 5:00 h pro Woche kalkuliert');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.SHOT) await row.screenshot({ path: `${process.env.SHOT}/woche-projekt.png` });
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.screenshot({ path: `${process.env.SHOT}/woche-projekt-breit.png` });
    await page.setViewportSize({ width: 390, height: 844 });
  }
  await row.getByRole('link', { name: /fällt aus/ }).click();
  await expect(page.getByRole('dialog')).toContainText(`Ines Insel ${tag}`);
  await expect(page.getByRole('dialog')).toContainText(`Schule ${tag}`);
  await owner.close();
});

test('an office: rates by group, a day divided between projects on the phone, and a budget that runs out', async ({ browser }) => {
  const code = `B${Date.now() % 1e6}`;
  const owner = await ownerContext(browser, { width: 360, height: 780 });
  const page = await owner.newPage();
  const lead = await createPerson(browser, `Dora Draft ${code}`, { startDate: '2026-02-01', trackingStart: '2026-02-01' });
  for (const [c, more] of [[`${code}A`, { byGroup: true, budgetMinutes: 600 }], [`${code}X`, { rate: 50 }]] as const) expect((await owner.request.post('/api/admin/projects', { data: { code: c, name: `Haus ${c}`, billable: true, active: true, ...more } })).ok()).toBeTruthy();
  const label = (c: string) => `${code}${c} – Haus ${code}${c}`;

  // somebody clocked the whole day on one project
  const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 360, height: 780 } });
  const mine = await ctx.newPage();
  await login(mine, lead.email);
  await mine.goto('/app/woche?d=2026-03-04');
  await mine.waitForLoadState('networkidle');
  await mine.getByRole('button', { name: 'Buchung hinzufügen' }).first().click();
  await mine.getByLabel('Datum').fill('2026-03-04');
  await mine.getByLabel('Beginn').fill('08:00');
  await mine.getByLabel('Ende').fill('18:30');
  await mine.getByLabel('Pause (min)').fill('30');
  await mine.getByLabel('Projekt / Kostenstelle').selectOption({ label: label('A') });
  await mine.getByRole('button', { name: 'Speichern' }).click();
  await expect(mine.getByRole('dialog')).toHaveCount(0);
  await mine.getByRole('button', { name: 'Bearbeiten' }).click();
  await mine.getByRole('button', { name: 'Auf Projekte aufteilen' }).click();
  await expect(mine.getByTestId('split-left')).toContainText('10:00 h');
  await mine.getByLabel('Projekt', { exact: true }).selectOption({ label: label('X') });
  await mine.getByLabel('Dauer (h:mm)').fill('11');
  await mine.getByRole('button', { name: 'Aufteilen', exact: true }).click();
  await expect(mine.getByRole('alert').filter({ hasText: 'Das ist mehr, als in der Buchung steht.' })).toBeVisible();
  await mine.getByLabel('Dauer (h:mm)').fill('1:30');
  await expect(mine.getByTestId('split-left')).toContainText('8:30 h');
  if (process.env.SHOT) await mine.screenshot({ path: `${process.env.SHOT}/aufteilen.png` });
  await mine.getByRole('button', { name: 'Aufteilen', exact: true }).click();
  await expect(mine.getByRole('dialog')).toHaveCount(0);
  await expect(mine.getByText('17:00 – 18:30')).toBeVisible();
  await expect(mine.getByText('08:00 – 17:00')).toBeVisible();
  await ctx.close();

  // 8:30 h of 10: the start page says so, and the amount waits for the group
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('tight-budgets').getByRole('link', { name: `Haus ${code}A` }).click();
  await page.getByLabel('Von', { exact: true }).fill('2026-03-01');
  await page.getByLabel('Bis', { exact: true }).fill('2026-03-31');
  await page.getByLabel('Stundensatz und Betrag').check();
  await page.getByRole('button', { name: 'Anzeigen' }).click();
  await expect(page.getByTestId('groupless')).toContainText(`Dora Draft ${code}`);
  const report = page.url();
  await page.getByRole('link', { name: 'Gruppen zuordnen' }).click();
  await page.waitForURL('**/saetze');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '+ Gruppe' }).click();
  await page.keyboard.type(`Zeichnen ${code}`);
  await page.getByLabel(/^Satz der Gruppe/).last().fill('80');
  await page.getByLabel(`Gruppe von Dora Draft ${code}`).selectOption({ label: `Zeichnen ${code}` });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/saetze.png`, fullPage: true });
  await page.goto(report);
  await expect(page.getByText('680,00 €').first()).toBeVisible();
  // the form of a project with rates by group can be saved as it is
  await page.goto('/admin/projekte');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: `Haus ${code}X bearbeiten` }).click();
  await page.getByLabel('Abrechnung').selectOption({ label: 'nach Stunden, Satz je Gruppe' });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Satz je Gruppe', { exact: true })).toHaveCount(2);
  await owner.close();
});

test('hours without a project are put on one and downloaded for the customer', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  const code = `K${Date.now() % 1e6}`;
  const { id } = await createPerson(browser, `Paul Projekt ${code}`, { startDate: '2026-02-01', trackingStart: '2026-02-01' });
  for (const [date, note] of [['2026-02-09', 'Fenster gesetzt'], ['2026-02-10', 'Abdichtung']]) expect((await owner.request.post('/api/entries', { data: { userId: id, date, start: '08:00', end: '12:00', breakMinutes: 0, note } })).ok()).toBeTruthy();
  await page.goto('/admin/projekte');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: '+ Projekt anlegen' }).click();
  await page.getByLabel('Kürzel').fill(code);
  await page.getByLabel('Name', { exact: true }).fill(`Umbau ${code}`);
  await page.getByLabel('Kunde', { exact: true }).fill('Familie Muster');
  await page.getByLabel('Stundensatz netto (€)').fill('acht');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Bitte den Stundensatz als Betrag angeben')).toBeVisible();
  await page.getByLabel('Stundensatz netto (€)').fill('');
  await page.getByLabel('Satz Lehrlinge, Hilfskräfte (€)').fill('48');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Bitte auch den Stundensatz angeben.')).toBeVisible();
  await page.getByLabel('Stundensatz netto (€)').fill('72,50');
  await page.getByLabel('Satz Reisezeit (€)').fill('40,5');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/projekt-saetze.png`, fullPage: true });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('link', { name: `Stunden von Umbau ${code}` })).toBeVisible();
  await page.getByRole('button', { name: `Umbau ${code} bearbeiten` }).click();
  await expect(page.getByLabel('Satz Reisezeit (€)')).toHaveValue('40,50');
  await expect(page.getByLabel('Satz Lehrlinge, Hilfskräfte (€)')).toHaveValue('48');
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/projekte.png`, fullPage: true });

  await page.goto('/admin/projekte/ohne?von=2026-02-09&bis=2026-02-10');
  await page.waitForLoadState('networkidle');
  for (const box of await page.getByRole('checkbox', { name: new RegExp(`Paul Projekt ${code}`) }).all()) await box.check();
  await page.getByLabel('2 Buchungen zuordnen zu').selectOption({ label: `${code} – Umbau ${code}` });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zuordnen.png`, fullPage: true });
  await page.getByRole('button', { name: 'Zuordnen' }).click();
  await expect(page.getByText('2 Buchungen geändert.')).toBeVisible();
  await expect(page.getByText(`Paul Projekt ${code}`)).toHaveCount(0);

  await page.goto('/admin/projekte');
  await page.getByRole('link', { name: `Stunden von Umbau ${code}` }).click();
  await page.getByLabel('Von', { exact: true }).fill('2026-02-01');
  await page.getByLabel('Bis', { exact: true }).fill('2026-02-28');
  await page.getByLabel('Namen der Personen').check();
  await page.getByRole('button', { name: 'Anzeigen' }).click();
  await expect(page.getByText('580,00 €')).toBeVisible();
  await expect(page.getByText(`Noch nicht freigegeben, die Stunden können sich also ändern: Paul Projekt ${code} (Februar 2026).`)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/projekt.png`, fullPage: true });
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: 'PDF herunterladen' }).click()]);
  expect(download.suggestedFilename()).toBe(`Stundennachweis_${code}_2026-02-01_2026-02-28.pdf`);
  if (process.env.SHOT) await download.saveAs(`${process.env.SHOT}/nachweis.pdf`);

  // what is left of it, once it is known what an hour of Paul costs
  await expect(page.getByTestId('project-cost')).toContainText(`weil der Kostensatz fehlt: Paul Projekt ${code}`);
  expect((await owner.request.patch('/api/admin/users', { data: { id, hourlyCost: 20 } })).ok()).toBe(true);
  await page.reload();
  await expect(page.getByTestId('project-cost')).toContainText('Personalkosten 160,00 €, vom Betrag bleiben 420,00 €.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/projekt-kosten.png`, fullPage: true });

  // whoever leads Paul sees the same hours and nothing about money
  const lead = await createPerson(browser, `Vera Vorarbeiterin ${code}`);
  for (const data of [{ id: lead.id, role: 'manager' }, { id, managerId: lead.id }]) expect((await owner.request.patch('/api/admin/users', { data })).status()).toBe(200);
  const leading = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 390, height: 844 } });
  const site = await leading.newPage();
  await login(site, lead.email);
  await site.goto('/admin/projekte');
  if (process.env.SHOT) await site.screenshot({ path: `${process.env.SHOT}/projekte-leitung.png` });
  await site.getByRole('link', { name: `Umbau ${code}` }).click();
  await site.waitForURL(/projekte\/[0-9a-f-]{36}/);
  await site.goto(`${site.url()}?von=2026-02-01&bis=2026-02-28`);
  await expect(site.getByText('2 Buchungen')).toBeVisible();
  await expect(site.getByRole('link', { name: 'PDF herunterladen' })).toBeVisible();
  await expect(site.getByText('€')).toHaveCount(0);
  await expect(site.getByText('Stundensatz')).toHaveCount(0);
  await expect(site.getByText('zuordnen zu')).toHaveCount(0);
  if (process.env.SHOT) await site.screenshot({ path: `${process.env.SHOT}/projekt-leitung.png`, fullPage: true });
  await leading.close();
  await owner.close();
});

test('split duty at two customers: planned in one go, named in the plan, and the clock starts with the right one', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const mark = `${Date.now() % 1e6}`;
  const p = await createPerson(browser, `Rosa Runde ${mark}`);
  const project = async (name: string) => (await (await owner.request.post('/api/admin/projects', { data: { code: `${name.slice(0, 3)}${mark}`, name: `${name} ${mark}` } })).json()).project.id as string;
  const [praxis, schule] = [await project('Praxis'), await project('Schule')];
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-06-14');
  await page.waitForLoadState('networkidle');
  await page.getByRole('group', { name: 'Tag' }).getByRole('button', { name: /^Mo 14\.6\.,/ }).click();
  const row = page.getByRole('row', { name: new RegExp(`Rosa Runde ${mark}`) });
  await row.getByRole('button', { name: /^Schicht hinzufügen/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Beginn').fill('06:00');
  await sheet.getByLabel('Ende').fill('09:00');
  await sheet.getByLabel('Pause (min)').fill('0');
  await sheet.getByLabel('Ort').selectOption('office');
  await sheet.getByLabel('Projekt').selectOption(praxis);
  await sheet.getByRole('button', { name: 'Geteilter Dienst' }).click();
  const second = sheet.getByRole('group', { name: /Zweiter Teil/ });
  await expect(second.getByLabel('Projekt')).toHaveValue(praxis);
  await second.getByLabel('Projekt').selectOption(schule);
  await second.getByLabel('Ort').selectOption('field');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zwei-kunden.png`, fullPage: true });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(row.getByRole('button', { name: /06:00–09:00/ })).toContainText(`Praxis ${mark} · 3:00 h`);
  await expect(row.getByRole('button', { name: /17:00–21:00/ })).toContainText(`Schule ${mark} · 4:00 h`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/plan-projekte.png`, fullPage: true });

  // the only shift of today counts at any time of the day, also when it is over
  const planned = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date: today, start: '08:00', end: '16:00', breakMinutes: 30, projectId: schule } } });
  expect(planned.status(), await planned.text()).toBe(200);
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday: weekStart(today), force: true, notify: false } })).ok()).toBe(true);
  await owner.close();
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, extraHTTPHeaders: HEADERS });
  const own = await ctx.newPage();
  await login(own, p.email);
  await own.goto('/app');
  await expect(own.getByText(`Heute geplant:`).locator('..')).toContainText(`Schule ${mark}`);
  await own.waitForLoadState('networkidle');
  await own.getByTestId('timer-start').click();
  await expect.poll(async () => (await (await ctx.request.get('/api/timer')).json()).projectId).toBe(schule);
  if (process.env.SHOT) await own.screenshot({ path: `${process.env.SHOT}/uhr-projekt.png`, fullPage: true });
  // another project for this stretch stays chosen after the break
  const choice = own.getByLabel('Projekt / Kostenstelle');
  await own.getByTestId('timer-stop').click();
  await expect(own.getByTestId('timer-start')).toBeVisible();
  await choice.selectOption(praxis);
  for (const _ of [1, 2]) {
    await own.getByTestId('timer-start').click();
    await expect.poll(async () => (await (await ctx.request.get('/api/timer')).json()).projectId).toBe(praxis);
    await own.getByTestId('timer-stop').click();
    await expect(own.getByTestId('timer-start')).toBeVisible();
  }
  await expect(choice).toHaveValue(praxis);
  await ctx.close();
});

test('most hours in a month: set in the contract, the plan warns, and the team page names who is over it', async ({ browser }) => {
  const owner = await ownerContext(browser);
  const mark = `${Date.now() % 1e6}`;
  const p = await createPerson(browser, `Mia Knapp ${mark}`);
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${p.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  const most = page.getByLabel('Höchstens Stunden im Monat');
  await most.fill('400');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('eine Zahl von 1 bis 300 angeben')).toBeVisible();
  await most.fill('5');
  if (process.env.SHOT) await most.locator('..').screenshot({ path: `${process.env.SHOT}/grenze-feld.png` });
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText(/^Gespeichert/)).toBeVisible();
  await page.reload();
  await expect(most).toHaveValue('5');

  const put = await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date: today, start: '08:00', end: '16:00', breakMinutes: 30 } } });
  expect(put.status(), await put.text()).toBe(200);
  await page.goto(`/admin/dienstplan?w=${weekStart(today)}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'AZG-Prüfung' }).click();
  await expect(page.getByText(/höchstens 5:00 h sind vereinbart/).first()).toBeVisible();
  await page.goto('/admin');
  await expect(page.getByTestId('over-limit').getByRole('listitem').filter({ hasText: mark })).toContainText('höchstens 5:00 h sind vereinbart');
  if (process.env.SHOT) await page.getByTestId('over-limit').locator('..').screenshot({ path: `${process.env.SHOT}/grenze-team.png` });
  await owner.close();
});

test('staff list: who leads whom is read, and shown before anybody is created', async ({ browser }) => {
  const owner = await ownerContext(browser);
  // a name has no digits
  const n = (Date.now() % 1e8).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  const page = await owner.newPage();
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`Name\tE-Mail\tVorgesetzte:r\nAnna Ast${n}\tast.${n}@steinerfood.com\tBaum${n}\nBert Baum${n}\tbaum.${n}@steinerfood.com\t\nCem Chaos${n}\tchaos.${n}@steinerfood.com\tNiemand${n}`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  const of = (name: string) => page.getByRole('row').filter({ hasText: name });
  await expect(of(`ast.${n}`)).toContainText(`Vorgesetzte:r Bert Baum${n}`);
  await expect(of(`baum.${n}`)).toContainText('wird Führungskraft für 1 Person');
  await expect(of(`chaos.${n}`)).toContainText(`Vorgesetzte:r „Niemand${n}“ nicht gefunden, bitte später eintragen`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/liste-vorgesetzte.png`, fullPage: true });
  await owner.close();
});

test('roster: several shifts are changed at once, a day has two parts and weeks take turns', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  const name = `Gerda Geteilt ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2025-12-01' });
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-06-07');
  await page.waitForLoadState('networkidle');
  await page.getByRole('group', { name: 'Tag' }).getByRole('button', { name: /^Mo 7\.6\.,/ }).click();
  const row = page.getByRole('row', { name: new RegExp(name) });

  // lunch and dinner on Monday and Tuesday
  await row.getByRole('button', { name: /^Schicht hinzufügen/ }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByLabel('Beginn').fill('10:30');
  await sheet.getByLabel('Ende').fill('14:30');
  await sheet.getByLabel('Pause (min)').fill('0');
  await sheet.getByRole('button', { name: 'Geteilter Dienst' }).click();
  const second = sheet.getByRole('group', { name: /Zweiter Teil/ });
  await second.getByLabel('Beginn').fill('14:00');
  await second.getByLabel('Ende').fill('21:30');
  await sheet.getByRole('group', { name: 'Auch an diesen Tagen' }).getByRole('button', { name: 'Di 8.' }).click();
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByRole('alert')).toContainText('nach dem Ende des ersten');
  await second.getByLabel('Beginn').fill('17:00');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/geteilt.png` });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(row.getByRole('button', { name: /17:00–21:30/ })).toBeVisible();
  await expect(row).toContainText('17:00 h');

  // the name takes all shifts of the week, one of them is left out again
  await page.getByRole('button', { name: 'Weitere' }).click(); // on a phone
  await page.getByRole('button', { name: 'Mehrere ändern' }).click();
  const bar = page.getByTestId('picked');
  await expect(bar.getByRole('button', { name: 'Ändern' })).toBeDisabled();
  await row.getByRole('button', { name }).click();
  await expect(bar).toContainText('4 Schichten gewählt');
  await row.getByRole('button', { name: /17:00–21:30/ }).click();
  await expect(bar).toContainText('3 Schichten gewählt');
  await row.getByRole('button', { name: /10:30–14:30/ }).click();
  await expect(bar).toContainText('2 Schichten gewählt');
  await page.getByRole('button', { name: 'Alle Schichten dieses Tages wählen' }).or(page.getByRole('columnheader', { name: /^Mo / }).getByRole('button')).first().click();
  await expect(bar).toContainText('4 Schichten gewählt');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/mehrere.png` });
  await bar.getByRole('button', { name: 'Ändern' }).click();
  const change = page.getByRole('dialog', { name: '4 Schichten ändern' });
  await change.getByRole('button', { name: 'Ändern' }).click();
  await expect(change.getByRole('alert')).toHaveText('Bitte angeben, was sich ändern soll.');
  await change.getByLabel('Notiz').fill('Festzelt');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/mehrere-fenster.png` });
  await change.getByRole('button', { name: 'Ändern' }).click();
  await expect(page.getByRole('status').filter({ hasText: '4 Schichten geändert.' })).toBeVisible();
  await expect(bar).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Mehrere ändern' })).toBeFocused();

  // every second week
  await page.getByRole('button', { name: 'Weiter kopieren' }).click();
  const copy = page.getByRole('dialog');
  await copy.getByLabel('Wie oft?').selectOption('2');
  await copy.getByLabel('Wie viele Male?').selectOption('2');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/abwechselnd.png` });
  await copy.getByRole('button', { name: 'Kopieren' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'in 2 Wochen (jede zweite Woche) übernommen' })).toBeVisible();
  for (const [w, n] of [['2027-06-14', 0], ['2027-06-21', 4], ['2027-06-28', 0], ['2027-07-05', 4]] as const) {
    await page.goto(`/admin/dienstplan?w=${w}`);
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('row', { name: new RegExp(name) }).getByText('–14:30').or(page.getByRole('row', { name: new RegExp(name) }).getByText('–21:30'))).toHaveCount(n);
  }
  await owner.request.patch('/api/admin/users', { data: { id: p.id, active: false } });
  await owner.close();
});

test('roster check: a finding opens the shift it is about and is looked for again', async ({ browser }) => {
  const owner = await ownerContext(browser, { width: 1200, height: 900 });
  const name = `Paul Pause ${Date.now() % 1e6}`;
  const p = await createPerson(browser, name, { startDate: '2025-12-01' });
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: p.id, date: '2027-08-03', start: '08:00', end: '16:00', breakMinutes: 0, location: 'office' } } })).ok()).toBe(true);
  const page = await owner.newPage();
  await page.goto('/admin/dienstplan?w=2027-08-02');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'AZG-Prüfung' }).click();
  const finding = page.getByRole('listitem').filter({ hasText: name });
  await expect(finding).toContainText('ause');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/hinweis.png` });
  await finding.getByRole('button', { name: `Schicht 08:00–16:00 von ${name} am 3.8. ändern` }).click();
  const sheet = page.getByRole('dialog', { name: `Schicht bearbeiten · ${name}` });
  await sheet.getByLabel('Pause (min)').fill('30');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(finding).toHaveCount(0);
  await owner.request.patch('/api/admin/users', { data: { id: p.id, active: false } });
  await owner.close();
});

test('phone: the own number is entered in the profile and starts a call when somebody is needed', async ({ browser, page }) => {
  const owner = await ownerContext(browser, { width: 390, height: 844 });
  const stamp = Date.now() % 1e6;
  const away = await createPerson(browser, `Vera Verhindert ${stamp}`, { startDate: '2025-12-01' });
  const helper = await createPerson(browser, `Hanno Hilft ${stamp}`, { startDate: '2025-12-01' });
  await login(page, helper.email);
  await page.goto('/app/profil');
  await page.waitForLoadState('networkidle');
  const field = page.getByLabel('Telefon');
  await field.fill('gerne per Mail');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Bitte prüfe die Telefonnummer' })).toBeVisible();
  await field.fill('0664 / 123 45 67');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Gespeichert.' })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/telefon-profil.png`, fullPage: true });

  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: away.id, date: '2027-09-07', start: '08:00', end: '12:00', breakMinutes: 0, location: 'office' } } })).ok()).toBe(true);
  const admin = await owner.newPage();
  await admin.goto(`/admin/mitarbeiter/${helper.id}?tab=stammdaten`);
  await admin.waitForLoadState('networkidle');
  await expect(admin.getByRole('link', { name: `Hanno Hilft ${stamp} anrufen: 0664 / 123 45 67` })).toHaveAttribute('href', 'tel:06641234567');
  // another change in the form leaves the number alone
  await admin.getByLabel('Personalnummer').fill(`T${stamp}`);
  await admin.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(admin.getByText('Gespeichert.', { exact: true })).toBeVisible();
  await expect(admin.getByLabel('Telefon (optional)')).toHaveValue('0664 / 123 45 67');

  const plan = await owner.request.get('/admin/dienstplan?w=2027-09-06');
  const shift = new RegExp(`"id":"([0-9a-f-]{36})"[^{}]*${away.id}`).exec((await plan.text()).replaceAll('\\"', '"'))![1];
  await admin.goto(`/admin/dienstplan?w=2027-09-06&ersatz=${shift}`);
  const row = admin.getByTestId('candidate').filter({ hasText: `Hanno Hilft ${stamp}` });
  await expect(row.getByRole('link', { name: /anrufen/ })).toHaveAttribute('href', 'tel:06641234567');
  await row.scrollIntoViewIfNeeded();
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/telefon-ersatz.png` });
  for (const p of [away, helper]) await owner.request.patch('/api/admin/users', { data: { id: p.id, active: false } });
  await owner.close();
});

test('a link from a mail leads to its page after the login', async ({ page, browser }) => {
  const { email } = await createPerson(browser, 'Lina Link');
  await page.goto('/app/monat?m=2026-11');
  await page.waitForURL(/\/login\?next=/);
  await login(page, email);
  await page.waitForURL(/\/app\/monat\?m=2026-11$/);
});

test('payroll asks about a month, and an admin answers on the phone', async ({ page, browser }) => {
  await createPerson(browser, 'Rita Rückfrage', { trackingStart: '2026-01-01' });
  const ctx = await ownerContext(browser);
  const email = `handy.kanzlei.${process.pid}.${Date.now()}@steinerfood.com`;
  expect((await ctx.request.post('/api/admin/users', { data: { email, name: 'Kanzlei Fragner', role: 'payroll', personnelNo: null, managerId: null, sendInvite: false, sendOnboarding: false, employment: EMPLOYMENT } })).status()).toBe(201);
  await login(page, email);
  await page.goto('/admin/export?m=2026-03');
  const mine = page.locator('#rueckfragen');
  await mine.getByLabel('Zu wem im März 2026').selectOption({ label: 'Rita Rückfrage' });
  await mine.getByLabel('Rückfrage', { exact: true }).fill('Wie viele Kilometer waren es am 12.?');
  await mine.getByRole('button', { name: 'Rückfrage senden' }).click();
  await expect(mine.getByRole('status')).toHaveText('Rückfrage gesendet.');
  await expect(mine.getByTestId('payroll-questions')).toContainText('Noch keine Antwort');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/rueckfrage-kanzlei.png`, fullPage: true });

  const admin = await ctx.newPage();
  await admin.goto('/admin');
  await admin.getByTestId('payroll-asks').getByRole('link').click();
  await admin.waitForURL(/\/admin\/export\?m=\d{4}-\d\d#rueckfragen/);
  const item = admin.getByTestId('payroll-questions').locator('li').filter({ hasText: 'Rita Rückfrage' });
  await item.getByLabel('Antwort').fill('84 km, die Liste liegt bei den Belegen.');
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/rueckfrage-admin.png`, fullPage: true });
  await item.getByRole('button', { name: 'Antworten' }).click();
  await expect(admin.locator('#rueckfragen').getByRole('status')).toHaveText('Antwort gesendet.');
  await ctx.close();

  await page.reload();
  await expect(mine.getByTestId('payroll-questions')).toContainText('84 km, die Liste liegt bei den Belegen.');
  await expect(mine.getByRole('button', { name: 'Zurücknehmen' })).toHaveCount(0);
});

test('payroll looks a day up and asks about it', async ({ page, browser }) => {
  const name = `Moni Monat ${Date.now() % 1e6}`;
  const person = await createPerson(browser, name, { trackingStart: '2026-01-01' });
  const ctx = await ownerContext(browser);
  expect((await ctx.request.post('/api/entries', { data: { userId: person.id, date: '2026-03-12', start: '07:00', end: '16:00', breakMinutes: 30, type: 'work', location: 'office', note: 'Nur für das Team' } })).ok()).toBe(true);
  const email = `handy.kanzlei2.${process.pid}.${Date.now()}@steinerfood.com`;
  expect((await ctx.request.post('/api/admin/users', { data: { email, name: 'Kanzlei Nachschlag', role: 'payroll', personnelNo: null, managerId: null, sendInvite: false, sendOnboarding: false, employment: EMPLOYMENT } })).status()).toBe(201);
  await login(page, email);
  await page.goto('/admin/export?m=2026-03');
  await page.locator('#summen').getByRole('link', { name }).click();
  await page.waitForURL(`**/admin/export/monat/${person.id}?m=2026-03`);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText(name);
  const day = page.getByTestId('month-days').locator('tr').filter({ hasText: '12.3.' });
  await expect(day).toContainText('07:00–16:00');
  await expect(day).toContainText('30 min');
  await expect(day).toContainText('8:30 h');
  await expect(page.getByRole('main')).not.toContainText('Nur für das Team');
  await page.waitForLoadState('networkidle');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(() => innerWidth));
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/monat-kanzlei.png`, fullPage: true });
  await day.getByRole('button', { name: 'Rückfrage zu Do, 12.3.' }).click();
  const box = page.getByLabel(`Rückfrage zu ${name}`);
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('Do, 12.3.: ');
  await box.press('End');
  await box.pressSequentially('War das ein Außendienst?');
  await page.getByRole('button', { name: 'Rückfrage senden' }).click();
  await expect(page.locator('#rueckfragen').getByRole('status')).toHaveText('Rückfrage gesendet.');
  await expect(page.getByTestId('payroll-questions')).toContainText('Do, 12.3.: War das ein Außendienst?');
  await expect(box).toHaveValue('');

  // the admin comes from the question to the month where times are changed
  const admin = await ctx.newPage();
  await admin.goto('/admin/export?m=2026-03');
  await admin.getByTestId('payroll-questions').getByRole('link', { name }).click();
  await admin.waitForURL(`**/admin/mitarbeiter/${person.id}?m=2026-03`);
  await admin.goto(`/admin/export/monat/${person.id}?m=2026-03`);
  await admin.waitForURL(`**/admin/mitarbeiter/${person.id}?m=2026-03`);
  await ctx.close();
  expect((await page.goto(`/admin/export/monat/00000000-0000-4000-8000-000000000000?m=2026-03`))!.status()).toBe(404);
});

test('on-call weeks go round, a day changes hands, and what is over is taken over with one tap', async ({ page, browser }) => {
  const stamp = Date.now() % 1e6;
  const three = await createPerson(browser, `Ohne App ${stamp}`, { trackingStart: '2026-01-01' });
  const [one, two] = [await createPerson(browser, `Rudi Ruf ${stamp}`, { trackingStart: '2026-01-01' }), await createPerson(browser, `Berta Bereit ${stamp}`, { trackingStart: '2026-01-01' })];
  const ctx = await ownerContext(browser);
  const admin = await ctx.newPage();
  await admin.goto('/admin/dienstplan');
  await admin.getByRole('button', { name: 'Weitere' }).click(); // on a phone
  await admin.getByRole('link', { name: 'Rufbereitschaft' }).click();
  await admin.waitForURL('**/admin/rufbereitschaft');
  await admin.waitForLoadState('networkidle');
  await admin.getByRole('button', { name: '+ Einteilen' }).click();
  const form = admin.getByRole('dialog', { name: 'Rufbereitschaft einteilen' });
  await form.getByRole('checkbox', { name: `Rudi Ruf ${stamp}` }).check();
  await form.getByRole('checkbox', { name: `Berta Bereit ${stamp}` }).check();
  // a night only every few days, with the next person each time
  await form.getByLabel('Wechsel', { exact: true }).selectOption({ label: 'alle paar Tage' });
  await expect(form.getByTestId('rota-preview').locator('li')).toHaveCount(6);
  await expect(form.getByTestId('rota-preview').locator('li').nth(1)).toContainText(`Berta Bereit ${stamp}`);
  await form.getByLabel('Alle wie viele Tage?').fill('1');
  await expect(form.getByText('Bitte 2 bis 60 Tage angeben.')).toBeVisible();
  await form.getByLabel('Alle wie viele Tage?').fill('7');
  await expect(form.getByTestId('rota-preview').locator('li')).toHaveCount(4);
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/ruf-alle-tage.png` });
  await form.getByLabel('Wechsel', { exact: true }).selectOption({ label: 'jede Woche' });
  // the week before last, so that there is something to take over, and the three after it
  const day = new Date();
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7) - 7);
  await form.getByLabel('Erster Tag').fill(day.toISOString().slice(0, 10));
  await expect(form.getByTestId('rota-preview').locator('li')).toHaveCount(4);
  await expect(form.getByTestId('rota-preview').locator('li').nth(1)).toContainText(`Berta Bereit ${stamp}`);
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/ruf-einteilen.png` });
  await form.getByRole('button', { name: 'Einteilen und verständigen' }).click();
  await expect(form).toBeHidden();
  const plan = admin.getByTestId('duty-plan');
  await expect(plan.locator('li').filter({ hasText: `${stamp}` })).toHaveCount(3);
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/ruf-plan.png`, fullPage: true });
  await plan.locator('li').filter({ hasText: `Berta Bereit ${stamp}` }).last().getByRole('button', { name: /ändern/ }).click();
  const sheet = admin.getByRole('dialog', { name: `Rufbereitschaft: Berta Bereit ${stamp}` });
  for (const i of [1, 2, 3, 4, 5, 6]) await sheet.getByRole('checkbox').nth(i).uncheck();
  await sheet.getByLabel('Wer übernimmt?').selectOption({ label: `Rudi Ruf ${stamp}` });
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/ruf-aendern.png` });
  await sheet.getByRole('button', { name: 'Übergeben und verständigen' }).click();
  await expect(sheet).toBeHidden();
  // whoever plans the shifts sees who has the night before
  const next = new Date(day);
  next.setUTCDate(next.getUTCDate() + 14);
  await admin.goto(`/admin/dienstplan?w=${next.toISOString().slice(0, 10)}`);
  const night = admin.getByRole('row').filter({ hasText: `Rudi Ruf ${stamp}` }).getByTestId('plan-duty');
  await expect(night).toHaveCount(7);
  await expect(night.first()).toContainText('17:00–08:00');
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/ruf-dienstplan.png`, fullPage: true });
  await admin.goto('/admin/rufbereitschaft');
  // for somebody who never opens the app
  expect((await ctx.request.post('/api/admin/oncall', { data: { action: 'save', from: day.toISOString().slice(0, 10), weeks: 1, people: [three.id], start: '17:00', end: '08:00', daysOff: 'none' } })).status()).toBe(200);
  await admin.reload();
  await admin.getByText('Die letzten zwei Monate').click();
  const over = admin.getByTestId('duty-past').locator('li').filter({ hasText: `Ohne App ${stamp}` });
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/ruf-eintragen.png`, fullPage: true });
  admin.once('dialog', (d) => d.accept());
  await over.getByRole('button', { name: /eintragen/ }).click();
  await expect(over.getByRole('button', { name: /eintragen/ })).toHaveCount(0);
  await expect(over).toContainText('eingetragen');

  await login(page, one.email);
  await page.goto(`/app/woche?d=${day.toISOString().slice(0, 10)}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('duties').locator('li')).toHaveCount(7);
  await expect(page.getByTestId('duties').locator('li').nth(5)).toHaveText(/^Sa, \S+ 08:00–08:00 \(24 h\)$/);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/ruf-woche.png`, fullPage: true });
  await page.getByTestId('book-duties').click();
  await expect(page.getByTestId('book-duties')).toHaveCount(0);
  await expect(page.getByTestId('duties').getByText('gebucht').first()).toBeVisible();
  await page.goto('/app');
  await expect(page.getByTestId('duties').locator('li')).toHaveCount(1);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/ruf-heute.png`, fullPage: true });
  // the plan is shared by all tests of the company, and who is on call and gone stays in it
  for (const { id } of [one, two, three]) {
    for (let i = 0; i < 28; i++) await ctx.request.post('/api/admin/oncall', { data: { action: 'change', userId: id, dates: [new Date(day.getTime() + i * 86400_000).toISOString().slice(0, 10)], to: null } });
    expect((await ctx.request.patch('/api/admin/users', { data: { id, active: false } })).status()).toBe(200);
  }
  await ctx.close();
});

test('new hours for several people at once: a short Friday from next month on', async ({ browser }) => {
  const stamp = Date.now() % 1e6;
  // a week nobody else in the test company has
  const minutes = 2000 + (stamp % 200);
  const text = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, '0')}`;
  const names = [`Frieda Freitag ${stamp}`, `Fritz Freitag ${stamp}`, `Otto Ohne ${stamp}`];
  const people = [];
  for (const name of names) people.push(await createPerson(browser, name, { weeklyMinutes: minutes, trackingStart: '2026-01-01', gleitzeit: name === names[2] }));
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  await page.goto('/admin/mitarbeiter');
  await page.getByRole('link', { name: 'Arbeitszeit ändern' }).click();
  await page.waitForURL('**/admin/mitarbeiter/arbeitszeit');
  await page.waitForLoadState('networkidle');
  const from = await page.getByLabel('Die neue Arbeitszeit gilt ab').inputValue();
  expect(from).toMatch(/-01$/);
  await page.getByRole('radio', { name: new RegExp(`^${text} h, Mo–Fr`) }).check();
  await page.getByLabel('Wochenstunden').fill('34:30');
  await page.getByRole('checkbox', { name: /^Die Tage sind verschieden lang/ }).check();
  for (const [d, h] of [[1, '7:30'], [2, '7:30'], [3, '7:30'], [4, '7:30'], [5, '4:00']]) await page.locator(`#h-days-${d}`).fill(String(h));
  const list = page.getByTestId('hours-people');
  await list.getByRole('checkbox', { name: names[2] }).uncheck();
  await page.getByRole('button', { name: 'Für 2 Personen ändern' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Die Tage ergeben zusammen' })).toBeVisible();
  await page.locator('#h-days-5').fill('4:30');
  await page.getByLabel(/Durchrechnung: lange und kurze/).check();
  await expect(list.getByRole('checkbox', { name: names[2] })).toBeDisabled();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/stunden-mehrere.png`, fullPage: true });
  await page.getByRole('button', { name: 'Für 2 Personen ändern' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'gilt für 2 Personen' })).toContainText('34:30 h, Mo–Do 7:30, Fr 4:30, Durchrechnung bis 45:00 h');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/stunden-fertig.png` });
  await page.goto(`/admin/mitarbeiter/${people[0].id}?tab=stammdaten`);
  await expect(page.getByTestId('earlier-contracts')).toContainText(`${text} h`);
  await page.goto(`/admin/mitarbeiter/${people[2].id}?tab=stammdaten`);
  await expect(page.getByTestId('earlier-contracts')).toHaveCount(0);
  await ctx.close();
});

test('every other Friday off: two weeks in turn for somebody on a building site', async ({ browser }) => {
  const name = `Bruno Baustelle ${Date.now() % 1e6}`;
  const { id, email } = await createPerson(browser, name, { weeklyMinutes: 2340, trackingStart: '2026-01-01' });
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1100, height: 900 });
  await page.goto(`/admin/mitarbeiter/${id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('checkbox', { name: /^Jede zweite Woche ist anders/ }).check();
  const box = page.getByTestId('e-turn');
  await expect(box).toContainText('Erste Woche: 42:00 h');
  await expect(box).toContainText('Zweite Woche: 36:00 h');
  await expect(page.locator('#e-vac')).toHaveValue('22.5');
  // a day that cannot be read is named
  await page.locator('#e-turn-second-5').fill('x');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText(/^Nicht gespeichert: Zweite Woche: Bitte für Fr/)).toBeVisible();
  await page.locator('#e-turn-second-5').fill('');
  await page.getByText('Ab diesem Tag, vorher bleibt alles wie bisher').click();
  await page.getByLabel('Neuer Vertrag gilt ab').fill(today);
  await page.locator('#e-turn-now').selectOption('second');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/zwei-wochen.png`, fullPage: true });
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.locator('#e-turn-first-5')).toHaveValue('6');
  await expect(page.locator('#e-turn-second-5')).toHaveValue('');
  await expect(page.getByTestId('earlier-contracts')).toContainText('39:00 h, Mo–Fr');
  // the phone keeps to 360 pixels
  await page.setViewportSize({ width: 360, height: 800 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) await box.screenshot({ path: `${process.env.SHOT}/zwei-wochen-handy.png` });
  await ctx.close();
  const own = await browser.newContext();
  const phone = await own.newPage();
  await login(phone, email);
  await phone.goto('/app/profil');
  await expect(phone.getByTestId('turn-week')).toHaveText(['Mo 9:00, Di 9:00, Mi 9:00, Do 9:00', 'Mo 9:00, Di 9:00, Mi 9:00, Do 9:00, Fr 6:00']);
  await expect(phone.getByText('39:00 h im Schnitt')).toBeVisible();
  await own.close();
});

test('a staff form that was open for long changes only what was changed in it', async ({ browser }) => {
  const { id } = await createPerson(browser, 'Alma Altbau', { trackingStart: '2026-01-01' });
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  await page.goto(`/admin/mitarbeiter/${id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  // meanwhile, on another device
  const no = `A${Date.now() % 1e7}`;
  expect((await ctx.request.patch('/api/admin/users', { data: { id, name: 'Alma Neubau', personnelNo: no, active: false } })).status()).toBe(200);
  await page.getByLabel('Telefon (optional)').fill('0664 1234567');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Gespeichert.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Name', { exact: true })).toHaveValue('Alma Neubau');
  await expect(page.getByLabel('Personalnummer')).toHaveValue(no);
  await expect(page.getByLabel('Telefon (optional)')).toHaveValue(/664/);
  await expect(page.getByRole('checkbox', { name: /^aktiv/ })).not.toBeChecked();
  await ctx.close();
});

test('an all-in salary is held against the overtime of the year', async ({ browser }) => {
  const year = new Date().getFullYear() - 1;
  const name = `Alma Allin ${Date.now() % 1e6}`;
  const { id } = await createPerson(browser, name, { weeklyMinutes: 2400, startDate: `${year}-09-01`, trackingStart: `${year}-09-01`, allIn: true, gleitzeit: false });
  const ctx = await ownerContext(browser);
  // two hours beyond eight on two working days
  let day = new Date(Date.UTC(year, 9, 5));
  while (day.getUTCDay() !== 2) day = new Date(day.getTime() + 86_400_000);
  for (const d of [0, 1]) {
    const date = new Date(day.getTime() + d * 86_400_000).toISOString().slice(0, 10);
    const r = await ctx.request.post('/api/entries', { data: { userId: id, date, start: '08:00', end: '18:30', breakMinutes: 30, type: 'work', location: 'office', reason: 'Nachtrag' } });
    expect(r.status(), await r.text()).toBe(201);
  }
  const page = await ctx.newPage();
  await page.goto(`/admin/all-in?jahr=${year}`);
  const row = page.getByTestId('all-in').getByRole('listitem').filter({ hasText: name });
  await expect(row).toContainText('4:00 h Überstunden mit 50 %');
  await row.getByRole('button', { name: /Gehalt eintragen/ }).click();
  const sheet = page.getByRole('dialog');
  await expect(sheet.getByLabel('Gilt ab')).toHaveValue(`${year}-10`);
  await sheet.getByLabel('Gehalt mit All-in (€)').fill('3.100');
  await sheet.getByLabel('Davon Grundgehalt (€)').fill('3.200');
  await sheet.getByLabel('Überstundenteiler').fill('150');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(sheet.getByRole('alert')).toContainText('höher als das ganze Gehalt');
  await sheet.getByLabel('Davon Grundgehalt (€)').fill('3.075');
  await expect(sheet).toContainText(/30,75/);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/all-in-form.png` });
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  // 4 x 30,75 against 25: only October has records
  await expect(row).toContainText('nicht gedeckt');
  await expect(row).toContainText(/Es fehlen\s+98,00\s*€/);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/all-in-phone.png`, fullPage: true });
  await page.setViewportSize({ width: 1280, height: 900 });
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/all-in-pc.png`, fullPage: true });
  await row.getByRole('button', { name: /Gehalt ändern/ }).click();
  await sheet.getByLabel('Gehalt mit All-in (€)').fill('3.500');
  await sheet.getByRole('button', { name: 'Speichern' }).click();
  await expect(row.getByText('gedeckt', { exact: true })).toBeVisible();
  await expect(row).toContainText('Es bleiben');
  await expect(row).toContainText(`September ${year}, November ${year} bis Dezember ${year}`);
  await ctx.close();
});

test('the end of a trial period and of a fixed term is entered with somebody new and stands on the start page in time', async ({ browser }) => {
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  const name = `Paul Probe ${Date.now() % 1e6}`;
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  await page.goto('/admin/mitarbeiter/neu');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Name', { exact: true }).fill(name);
  await page.getByLabel('Eintritt', { exact: true }).fill(day(-200));
  await expect(page.getByLabel('Probezeit', { exact: true })).toHaveCount(0); // long over
  await page.getByLabel('Eintritt', { exact: true }).fill(day(-1));
  await expect(page.getByLabel('Probezeit', { exact: true })).toHaveValue('1m');
  await expect(page.getByText('Fairhours erinnert dich am')).toBeVisible();
  await page.getByLabel('Eintritt', { exact: true }).fill(day(-20));
  await expect(page.getByText('Steht dann gleich auf der Startseite.')).toBeVisible();
  await page.getByLabel('Befristet bis (optional)').fill(day(170));
  if (process.env.SHOT) await page.getByLabel('Befristet bis (optional)').locator('xpath=ancestor::section').screenshot({ path: `${process.env.SHOT}/termine-neu.png` });
  await page.getByRole('button', { name: 'Anlegen' }).click();
  await page.waitForURL(/\/admin\/mitarbeiter\/[0-9a-f-]{36}/);
  await page.goto('/admin');
  const row = page.getByTestId('contract-dates').getByRole('listitem').filter({ hasText: name });
  await expect(row).toContainText('Probezeit endet am');
  await expect(row).toHaveCount(1); // the fixed term has time
  if (process.env.SHOT) await page.getByTestId('contract-dates').locator('xpath=ancestor::*[contains(@class,"card")][1]').screenshot({ path: `${process.env.SHOT}/termine-start.png` });
  await row.getByRole('link', { name }).click();
  await page.waitForURL(/tab=stammdaten/);
  const list = page.getByTestId('contract-dates');
  await expect(list.getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Termin eintragen' }).click();
  await expect(page.getByLabel('Was', { exact: true }).getByRole('option')).toHaveText(['Anderer Termin']);
  await page.getByLabel('Woran erinnern?').fill('Schlüssel zurückgeben');
  await page.getByLabel('Tag', { exact: true }).fill(day(5));
  await page.getByRole('form', { name: `Termin im Vertrag von ${name}` }).getByRole('button', { name: 'Speichern' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(3);
  await expect(list).toContainText('Schlüssel zurückgeben');
  if (process.env.SHOT) await list.locator('xpath=ancestor::*[contains(@class,"card")][1]').screenshot({ path: `${process.env.SHOT}/termine-person.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.goto('/admin');
  await expect(row).toHaveCount(2);
  await row.first().getByRole('button', { name: /Erledigt/ }).click();
  await expect(row).toHaveCount(1);
  await ctx.close();
});

test('crew day: an evening goes on after midnight, with the way home', async ({ browser }) => {
  const shift = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const names = ['Kellner', 'Barfrau'].map((n) => `${n} ${`${Date.now()}`.replace(/\d/g, (d) => 'abcdefghij'[Number(d)])}`);
  for (const name of names) await createPerson(browser, name);
  const ctx = await ownerContext(browser, { width: 360, height: 740 });
  const page = await ctx.newPage();
  await page.goto(`/admin/tag?d=${shift(-5)}`);
  await page.waitForLoadState('networkidle');
  const crew = page.locator('section', { has: page.getByRole('heading', { name: 'Wer war dabei?' }) });
  for (const name of names) await crew.getByLabel(name).check();
  const part = page.getByTestId('crew-part');
  await part.first().getByLabel('Beginn').fill('15:00');
  await part.first().getByLabel('Ende').fill('01:00');
  await part.first().getByLabel('Pause (min)').fill('30');
  await expect(part.first()).toContainText('Endet am');
  await page.getByRole('button', { name: 'Fahrt', exact: true }).last().click();
  await part.nth(1).getByLabel('Ende').fill('02:00');
  await part.nth(1).getByLabel(names[0]).check();
  await expect(part.nth(1)).toContainText(/Am (Mo|Di|Mi|Do|Fr|Sa|So), /);
  // a part after the evening that lies before it is said, too
  await part.nth(1).getByLabel('Beginn').fill('08:00');
  await part.nth(1).getByLabel('Ende').fill('09:00');
  await expect(part.nth(1)).toContainText('vor der Arbeit um 15:00');
  await part.nth(1).getByLabel('Beginn').fill('01:00');
  await part.nth(1).getByLabel('Ende').fill('02:00');
  await expect(page.getByTestId('crew-total')).toHaveText('10:30 h pro Person, davon 1:00 h Fahrt');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/partie-abend.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await page.getByRole('button', { name: 'Für 2 Personen eintragen' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Eingetragen für' })).toBeVisible();
  await expect(crew.getByRole('listitem').filter({ hasText: names[1] })).toContainText('schon gebucht: 15:00–01:00');
  await ctx.close();
});

test('crew day: one entry for everybody who was there, and the next day like the one before', async ({ browser }) => {
  const shift = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const mark = `${process.pid}${Date.now()}`.replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  const [driver, rider] = [`Fahrerin ${mark}`, `Mitfahrer ${mark}`];
  const ids = [(await createPerson(browser, driver)).id, (await createPerson(browser, rider)).id];
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  await page.goto('/admin');
  await page.getByRole('link', { name: 'Tag für mehrere eintragen' }).click();
  await page.waitForURL(/\/admin\/tag/);
  await page.goto(`/admin/tag?d=${shift(-3)}`);
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: 'Bitte auswählen, wer dabei war' })).toBeDisabled();
  const crew = page.locator('section', { has: page.getByRole('heading', { name: 'Wer war dabei?' }) });
  for (const name of [driver, rider]) await crew.getByLabel(name).check();
  const part = page.getByTestId('crew-part');
  await part.first().getByRole('button', { name: 'Fahrt' }).click();
  await part.first().getByLabel('Beginn').fill('06:30');
  await part.first().getByLabel('Ende').fill('07:30');
  await page.getByRole('button', { name: 'Arbeit', exact: true }).last().click();
  await expect(part.nth(1).getByLabel('Beginn')).toHaveValue('07:30');
  await part.nth(1).getByLabel('Ende').fill('16:00');
  await part.nth(1).getByLabel('Pause (min)').fill('30');
  await expect(page.getByTestId('crew-total')).toHaveText('9:00 h pro Person, davon 1:00 h Fahrt');
  const save = page.getByRole('button', { name: 'Für 2 Personen eintragen' });
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'wer gefahren ist' })).toBeVisible();
  await part.first().getByLabel(driver).check();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/partie-handy.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Eingetragen für' })).toContainText(rider);
  await expect(crew.getByRole('listitem').filter({ hasText: rider })).toContainText('schon gebucht: 06:30–07:30, 07:30–16:00');

  await page.goto(`/admin/tag?d=${shift(-2)}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: /^Wie am / }).click();
  await expect(crew.getByLabel(driver)).toBeChecked();
  await expect(part).toHaveCount(2);
  await expect(part.first().getByLabel(driver)).toBeChecked();
  await expect(part.first().getByLabel(rider)).not.toBeChecked();
  // another date keeps what was entered
  for (const day of [shift(-1), shift(-2)]) {
    await page.getByLabel('Datum').fill(day);
    await page.waitForURL(`**/admin/tag?d=${day}`);
    await expect(part).toHaveCount(2);
    await expect(part.nth(1).getByLabel('Pause (min)')).toHaveValue('30');
  }
  // back is back: the date follows the page
  await page.goBack();
  await expect(page.getByLabel('Datum')).toHaveValue(shift(-1));
  await page.waitForTimeout(800);
  await expect(page).toHaveURL(new RegExp(`d=${shift(-1)}$`));
  await page.goForward();
  await expect(page.getByLabel('Datum')).toHaveValue(shift(-2));
  await expect(part).toHaveCount(2);
  await save.click();
  await expect(page.getByRole('status').filter({ hasText: 'Eingetragen für' })).toBeVisible();
  for (const [i, text] of [[0, 'Reisezeit'], [1, 'nicht selbst gefahren']] as const) {
    await page.goto(`/admin/mitarbeiter/${ids[i]}?m=${shift(-2).slice(0, 7)}`);
    await expect(page.getByText(text).first()).toBeVisible();
  }
  await ctx.close();
  if (process.env.SHOT) {
    const wide = await ownerContext(browser, { width: 1280, height: 900 });
    const p = await wide.newPage();
    await p.goto(`/admin/tag?d=${shift(-1)}`);
    await p.waitForLoadState('networkidle');
    await p.getByRole('button', { name: /^Wie am / }).click();
    await p.screenshot({ path: `${process.env.SHOT}/partie-breit.png`, fullPage: true });
    await p.goto('/admin');
    await p.screenshot({ path: `${process.env.SHOT}/partie-start.png` });
    await wide.close();
  }
});

test('staff list: the vacation left of last year gets what this year gives', async ({ browser }) => {
  const ctx = await ownerContext(browser);
  const page = await ctx.newPage();
  const year = Number(today.slice(0, 4));
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill('Name\tEintritt\tResturlaub\nRita Rest\t01.03.2010\t12,5\nAlma Alt\t01.03.1999\t3');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  const row = (name: string) => page.getByRole('row').filter({ hasText: name });
  await expect(row('Rita Rest')).toContainText('12,5 offen');
  await page.getByLabel(`Nein, das ist der Rest aus ${year - 1}.`).check();
  await expect(row('Rita Rest')).toContainText('37,5 offen');
  await expect(row('Alma Alt')).toContainText('33 offen'); // 25 years of service: six weeks
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/import-resturlaub.png`, fullPage: true });
  await page.getByLabel(`Ja, so viele Tage sind ${year} noch offen`).check();
  await expect(row('Rita Rest')).toContainText('12,5 offen');
  await ctx.close();
});

test('some hours off: a doctor is asked for with the time it takes', async ({ browser }) => {
  const { email } = await createPerson(browser, `Arzt ${Date.now() % 1e6}`.replace(/\d/g, (d) => 'abcdefghij'[Number(d)]));
  const ctx = await browser.newContext({ extraHTTPHeaders: HEADERS, viewport: { width: 390, height: 844 } });
  const page = await ctx.newPage();
  await login(page, email);
  await page.goto('/app/abwesenheiten');
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Nur Stunden')).toHaveCount(0); // vacation is taken in days
  await page.getByLabel('Art', { exact: true }).selectOption({ label: 'Sonderurlaub' });
  await page.getByLabel('Nur Stunden').fill('halb');
  await page.getByRole('button', { name: 'Beantragen' }).click();
  await expect(page.getByText('Bitte die Stunden so angeben: 2 oder 1:30.')).toBeVisible();
  await page.getByLabel('Nur Stunden').fill('1:30');
  await expect(page.getByLabel('½ Tag')).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/stunden-frei.png`, fullPage: true });
  await page.getByRole('button', { name: 'Beantragen' }).click();
  await expect(page.getByText('Sonderurlaub (1:30 h)')).toBeVisible();
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByLabel('Nur Stunden').waitFor();
    await page.screenshot({ path: `${process.env.SHOT}/stunden-frei-breit.png` });
  }
  await ctx.close();
});

test('absences: the form says what days off cost, and a day of school every week is one entry', async ({ browser }) => {
  const year = today.slice(0, 4);
  const monday = weekStart(`${year}-03-10`); // no public holiday in this week
  const plus = (n: number) => localDate(new Date(new Date(`${monday}T12:00:00Z`).getTime() + n * 86_400_000));
  const who = await createPerson(browser, 'Uschi Urlaub', { startDate: '2020-01-01' });
  const boss = await ownerContext(browser, { width: 360, height: 780 });
  expect((await boss.request.post('/api/admin/vacation', { data: { userId: who.id, kind: 'start', date: `${year}-01-01`, days: 20 } })).status()).toBe(201);

  const ctx = await browser.newContext({ viewport: { width: 360, height: 780 } });
  const page = await ctx.newPage();
  await login(page, who.email);
  await page.goto('/app/abwesenheiten');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('absence-cost')).toHaveCount(0);
  await expect(page.getByTestId('absence-weekly')).toHaveCount(0);
  await page.getByLabel('Von').fill(monday);
  await page.getByLabel('Bis').fill(plus(6));
  await expect(page.getByTestId('absence-cost')).toHaveText('Das macht 5 Tage, danach bleiben 15 Tage Urlaub.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/urlaub-vorschau.png`, fullPage: true });
  await page.getByLabel('Von').fill(plus(5));
  await expect(page.getByTestId('absence-cost')).toHaveText('Diese Tage sind laut Vertrag, Dienstplan oder Feiertag ohnehin frei.');
  await page.getByLabel('Von').fill(monday);
  await page.getByRole('button', { name: 'Beantragen' }).click();
  await expect(page.getByText('Antrag gesendet: 5 Tage, danach bleiben 15 Tage Urlaub.')).toBeVisible();
  await expect(page.getByTestId('absence-cost')).toHaveCount(0);
  // the next one is looked at like the first
  await page.getByLabel('Von').fill(plus(3));
  await expect(page.getByTestId('absence-cost')).toContainText('ist bereits Urlaub beantragt');
  await page.getByLabel('Von').fill(plus(14));
  await expect(page.getByTestId('absence-cost')).toHaveText('Das macht 1 Tag, danach bleiben 14 Tage Urlaub.');
  await ctx.close();

  const admin = await boss.newPage();
  await admin.goto(`/admin/mitarbeiter/${who.id}?m=${monday.slice(0, 7)}`);
  await admin.waitForLoadState('networkidle');
  const form = admin.locator('form').filter({ has: admin.getByLabel('Art') });
  await form.getByLabel('Art').selectOption('training');
  await form.getByLabel('Von').fill(`${year}-03-01`);
  await form.getByLabel('Bis').fill(`${year}-03-21`);
  const weekly = form.getByTestId('absence-weekly');
  await weekly.getByRole('button', { name: 'Mi', exact: true }).click();
  await expect(weekly.getByRole('button', { name: 'Mi', exact: true })).toHaveAttribute('aria-pressed', 'true');
  if (process.env.SHOT) await admin.screenshot({ path: `${process.env.SHOT}/berufsschule.png`, fullPage: true });
  await form.getByRole('button', { name: 'Eintragen' }).click();
  // the requested vacation has one of the Wednesdays already
  await expect(form.getByRole('status')).toContainText('Ein Tag ist ausgelassen: Feiertag, frei oder schon belegt.');
  const school = admin.locator('li').filter({ hasText: 'Fortbildung' });
  await expect(school).toHaveCount(2);
  admin.once('dialog', (d) => d.accept());
  await school.first().getByRole('button', { name: 'Ab hier alle' }).click();
  await expect(school).toHaveCount(0);
  expect(await admin.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await boss.close();
});

test('vacation: open days are converted when somebody works on more days a week', async ({ browser }) => {
  const year = Number(today.slice(0, 4));
  const terms = { weeklyMinutes: 1200, workDays: [1, 3, 5], gleitzeit: false, allIn: false, vacationDaysPerYear: 15 };
  const who = await createPerson(browser, 'Wanda Wechsel', { startDate: '2020-01-01', trackingStart: today, ...terms, weeklyMinutes: 1800, workDays: [1, 2, 3, 4], vacationDaysPerYear: 20, earlier: [{ ...terms, until: `${year - 1}-12-31` }] });
  const boss = await ownerContext(browser, { width: 360, height: 780 });
  expect((await boss.request.post('/api/admin/vacation', { data: { userId: who.id, kind: 'start', date: `${year - 1}-12-01`, days: 6 } })).status()).toBe(201);
  const page = await boss.newPage();
  await page.goto(`/admin/mitarbeiter/${who.id}?tab=urlaub`);
  await page.waitForLoadState('networkidle');
  const hint = page.getByTestId('vacation-switch');
  await expect(hint).toContainText('sind es 4 statt 3 Arbeitstage pro Woche. Am Tag davor waren 6 Tage offen. Damit es gleich viele Wochen bleiben, werden daraus 8 Tage.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/urlaub-umrechnen.png`, fullPage: true });
  await hint.getByRole('button', { name: '+2 Tage als Korrektur eintragen' }).click();
  await expect(hint).toHaveCount(0);
  await expect(page.getByTestId('vacation-bookings')).toContainText('Umgerechnet von 3 auf 4 Arbeitstage pro Woche');
  await expect(page.getByTestId('vacation-years')).toContainText('28 Tage offen');
  // in the contract the vacation follows the days until somebody types it
  await page.goto(`/admin/mitarbeiter/${who.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Fr', exact: true }).click();
  await expect(page.getByLabel('Urlaubsanspruch (Arbeitstage/Jahr)')).toHaveValue('25');
  await expect(page.getByText('An 5 Arbeitstage pro Woche angepasst.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await boss.close();
});

test('end of a season: everybody whose term ends on one day gets that day as the last one', async ({ browser }) => {
  const plus = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const end = plus(20);
  const season = { startDate: plus(-60), trackingStart: plus(-60), vacationDaysPerYear: 30, workDays: [1, 2, 3, 4, 5, 6] };
  const people = [await createPerson(browser, 'Ina Saison', season), await createPerson(browser, 'Udo Saison', season)];
  const boss = await ownerContext(browser, { width: 360, height: 780 });
  for (const p of people) expect((await boss.request.post('/api/admin/contract-dates', { data: { userId: p.id, kind: 'fixed_term', due: end, lead: 42 } })).status()).toBe(200);
  const page = await boss.newPage();
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  const button = page.getByRole('button', { name: /^Austritt am .* für alle \d+ eintragen$/ });
  await expect(button).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/austritt-alle.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  page.once('dialog', (d) => {
    expect(d.message()).toContain('Urlaub und Zeitkonto werden dann bis zu diesem Tag gerechnet.');
    return d.accept();
  });
  await button.click();
  await expect(button).toHaveCount(0);
  await page.goto(`/admin/mitarbeiter/${people[0].id}?tab=stammdaten`);
  await expect(page.getByLabel('Austritt (optional)', { exact: true })).toHaveValue(end);
  await expect(page.getByTestId('contract-dates')).toContainText('erledigt sich mit dem Austritt');
  await boss.close();
});

test('settings: kitchen and service may have a shorter rest after split shifts', async ({ browser }) => {
  const boss = await ownerContext(browser, { width: 360, height: 780 });
  const made = await boss.request.post('/api/admin/departments', { data: { name: 'Hotelküche' } });
  expect(made.ok()).toBe(true);
  const page = await boss.newPage();
  await page.goto('/admin/einstellungen#geteilte-dienste');
  await page.waitForLoadState('networkidle');
  const group = page.getByRole('group', { name: /nach einem geteilten Dienst/ });
  await group.getByLabel('Hotelküche').check();
  if (process.env.SHOT) await group.screenshot({ path: `${process.env.SHOT}/geteilte-dienste.png` });
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText('Gespeichert.').first()).toBeVisible();
  await page.reload();
  await expect(group.getByLabel('Hotelküche')).toBeChecked();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await group.getByLabel('Hotelküche').uncheck();
  await page.getByRole('button', { name: 'Regeln speichern' }).click();
  await expect(page.getByText('Gespeichert.').first()).toBeVisible();
  await boss.close();
});

test('another season: somebody comes back, and the time before stays with its figures', async ({ browser }) => {
  const plus = (n: number) => localDate(new Date(Date.now() + n * 86_400_000));
  const last = localDate(new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1, 12)));
  const end = localDate(new Date(new Date(`${today.slice(0, 7)}-01T12:00:00Z`).getTime() - 86_400_000));
  const who = await createPerson(browser, 'Rita Rückkehr', { startDate: last, trackingStart: last, endDate: end, vacationDaysPerYear: 25 });
  const boss = await ownerContext(browser, { width: 360, height: 780 });
  const page = await boss.newPage();
  await page.goto(`/admin/mitarbeiter/${who.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  const form = page.getByTestId('comes-back');
  await form.getByLabel('Kommt wieder ab').fill(plus(40));
  await form.getByRole('button', { name: 'Wiedereintritt eintragen' }).click();
  await expect(form.getByRole('alert')).toContainText('Danach bleibt die Zeit davor, wie sie ist.');
  const [year, month] = last.split('-').map(Number);
  const done = await boss.request.post('/api/periods', { data: { action: 'approve', userId: who.id, year, month, force: true, gapsSeen: true, note: 'geprüft' } });
  expect(done.ok(), await done.text()).toBe(true);
  if (process.env.SHOT) await form.screenshot({ path: `${process.env.SHOT}/wiedereintritt.png` });
  await form.getByRole('button', { name: 'Wiedereintritt eintragen' }).click();
  await expect(form).toHaveCount(0);
  await expect(page.getByLabel('Austritt (optional)', { exact: true })).toHaveValue('');
  await page.goto(`/admin/mitarbeiter/${who.id}?tab=urlaub`);
  await expect(page.getByText(/^Frühere Beschäftigung bis /)).toBeVisible();
  await expect(page.getByTestId('leaving')).toContainText('Anteil nach dem Austritt');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/wiedereintritt-urlaub.png`, fullPage: true });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await boss.close();
});

test('somebody new who is entered a few days late has an account from the first day on', async ({ browser }) => {
  const back = (n: number) => localDate(new Date(Date.now() - n * 86_400_000));
  const boss = await ownerContext(browser, { width: 360, height: 780 });
  const page = await boss.newPage();
  await page.goto('/admin/mitarbeiter/neu');
  await page.waitForLoadState('networkidle');
  await page.getByText(/^Weitere Angaben \(Zeiterfassung/).click();
  const [start, track] = [page.getByLabel('Eintritt', { exact: true }), page.getByLabel('Zeiterfassung ab')];
  await expect(track).toHaveValue(today);
  await start.fill(back(3));
  await expect(track).toHaveValue(back(3));
  // years ago: the time before was not recorded here
  await start.fill(back(900));
  await expect(track).toHaveValue(today);
  // what somebody typed stays
  await track.fill(back(10));
  await start.fill(back(5));
  await expect(track).toHaveValue(back(10));
  await boss.close();
});

test('staff list with times: one tap makes them the first week of the roster', async ({ browser }) => {
  const ctx = await ownerContext(browser, { width: 360, height: 800 });
  const page = await ctx.newPage();
  const tag = (Date.now() % 1e6).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  // a week of its own, without a holiday
  let monday = addDays(weekStart(today), 56);
  while ([0, 1, 2, 3, 4].some((n) => holidayMap([Number(addDays(monday, n).slice(0, 4))]).has(addDays(monday, n)))) monday = addDays(monday, 7);
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`Name\tStunden/Woche\tDienstzeit\nIvana ${tag}\t30\tMo-Fr 7-13\nEva ${tag}\t20\tMo-Fr`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await page.getByRole('button', { name: '2 Personen anlegen' }).click();
  const week = page.getByTestId('staff-week');
  await expect(week).toContainText(`Bei einer Person stehen feste Zeiten, z. B. Ivana ${tag} Mo–Fr 7:00–13:00.`);
  await week.getByLabel('Woche mit dem').fill(addDays(monday, 2));
  await week.getByRole('button', { name: 'In den Dienstplan eintragen' }).click();
  await expect(week).toContainText('5 Schichten sind in der Woche ab');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/woche-import.png`, fullPage: true });
  await week.getByRole('link', { name: 'Zum Dienstplan' }).click();
  await page.waitForURL(`**/admin/dienstplan?w=${monday}`);
  await expect(page.getByText(`Ivana ${tag}`).first()).toBeVisible();
  // the next plan from Excel, with a column for each day and the dates: both are there, so it goes straight into that week
  const next = addDays(monday, 7);
  const days = ['Mo', 'Di', 'Mi', 'Do', 'Fr'].map((d, i) => `${d} ${Number(addDays(next, i).slice(8))}.${Number(addDays(next, i).slice(5, 7))}.${addDays(next, i).slice(0, 4)}`);
  await page.getByRole('button', { name: 'Weitere' }).click();
  await page.getByRole('link', { name: 'Aus Excel' }).click();
  await expect(page.getByRole('heading', { name: 'Wochenplan aus Excel' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  // a plan without dates is for the week it was opened from
  await page.getByLabel('Mitarbeiterliste').fill(`Name\tMo\tDi\tMi\nI. ${tag}\t12-18\t12-18\t12-18`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  // an initial will do: whose account it is stands next to it
  await expect(page.getByRole('cell', { name: `Ivana ${tag}` })).toBeVisible();
  await expect(week.getByLabel('Woche mit dem')).toHaveValue(monday);
  await page.getByLabel('Mitarbeiterliste').fill(`Name\t${days.join('\t')}\nIvana ${tag}\t12-18\tUrlaub\t12-18\tfrei\tfrei\nEva ${tag.slice(0, 1).toUpperCase()}${tag.slice(1)}\t8-12\t8-12\t\t\t`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-summary')).toContainText('2 schon vorhanden');
  await expect(week.getByLabel('Woche mit dem')).toHaveValue(next);
  await expect(week).toContainText(`trägst du bei den Abwesenheiten ein: Ivana ${tag} (Di Urlaub).`);
  await expect(page.getByRole('button', { name: 'Einladen' })).toHaveCount(0);
  await expect(page.getByText('Wo keine Arbeitstage stehen:')).toBeHidden();
  await week.getByRole('button', { name: 'In den Dienstplan eintragen' }).click();
  await expect(week.getByRole('status')).toContainText(/^[2-4] Schichten sind in der Woche ab/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/woche-plan.png`, fullPage: true });
  await ctx.close();
});

test('a plan with letters: what they mean is asked once, and known the next time', async ({ browser }) => {
  const letter = 'ABCDEFGHIJ'[Date.now() % 10];
  const [early, late, night] = [`Q${letter}`, `W${letter}`, `Y${letter}`];
  const tag = (Date.now() % 1e6).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  const name = `Ida K${tag}`;
  await createPerson(browser, name);
  const ctx = await ownerContext(browser, { width: 360, height: 800 });
  const page = await ctx.newPage();
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  const plan = `Name\tMo\tDi\tMi\tDo\tFr\n${name}\t${early}\t${early}\tfrei\t${late}\t${night}\n\n${early} = 6:00 - 14:00`;
  await page.getByLabel('Mitarbeiterliste').fill(plan);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  const ask = page.getByTestId('plan-codes');
  await expect(ask.getByLabel(early)).toHaveValue('06:00-14:00');
  await expect(ask.getByLabel(late)).toHaveValue('');
  await expect(page.getByText('2. Spalten prüfen')).toBeHidden();
  await ask.getByLabel(late).fill('zwei bis zehn');
  await ask.getByRole('button', { name: 'Weiter' }).click();
  await expect(ask.getByRole('alert')).toContainText(`Das ist keine Uhrzeit: ${late} „zwei bis zehn“.`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/kuerzel.png`, fullPage: true });
  await ask.getByLabel(late).fill('14-22');
  await ask.getByRole('button', { name: 'Weiter' }).click();
  await expect(page.getByTestId('plan-codes-known')).toContainText(`${early} = 06:00–14:00, ${late} = 14:00–22:00`);
  const week = page.getByTestId('staff-week');
  await expect(week.getByRole('button', { name: 'In den Dienstplan eintragen' })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/kuerzel-woche.png`, fullPage: true });
  await page.reload();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(plan);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('plan-codes-known')).toBeVisible();
  await page.getByTestId('plan-codes-known').getByRole('button', { name: 'Ändern' }).click();
  await expect(ask.getByLabel(late)).toHaveValue('14:00-22:00');
  await ctx.close();
});

test('a plan from Excel for the own team, by whoever leads it', async ({ browser }) => {
  const tag = (Date.now() % 1e6).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  const [lead, mine] = [await createPerson(browser, `Lena L${tag}`), await createPerson(browser, `Mira M${tag}`)];
  await createPerson(browser, `Fred F${tag}`);
  const owner = await ownerContext(browser);
  for (const data of [{ id: lead.id, role: 'manager' }, { id: mine.id, managerId: lead.id }]) expect((await owner.request.patch('/api/admin/users', { data })).status()).toBe(200);
  await owner.close();
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } });
  const page = await ctx.newPage();
  await login(page, lead.email);
  await page.goto('/admin/dienstplan?w=2027-03-01');
  await page.getByRole('link', { name: 'Aus Excel' }).click();
  await expect(page.getByRole('heading', { name: 'Wochenplan aus Excel' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`| Name | Mo | Di | Mi |\n|---|---|---|---|\n| Mira | 8-16 | 8-16 | U |\n| Fred F${tag} | 8-16 | 8-16 | 8-16 |`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-summary')).toContainText('1 schon vorhanden');
  await expect(page.getByText('Nicht in deinem Team gefunden')).toBeVisible();
  await expect(page.getByRole('button', { name: /anlegen|Einladen/ })).toHaveCount(0);
  await expect(page.getByText('Wo keine Arbeitstage stehen')).toBeHidden();
  await expect(page.getByTestId('staff-week')).toContainText(`trägst du bei den Abwesenheiten ein: Mira M${tag} (Mi Urlaub).`);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/team-plan.png`, fullPage: true });
  await page.getByTestId('staff-week').getByRole('button', { name: 'In den Dienstplan eintragen' }).click();
  await expect(page.getByTestId('staff-week')).toContainText('2 ');
  await page.goto('/admin/dienstplan?w=2027-03-01');
  await expect(page.getByText(`Mira M${tag}`).first()).toBeVisible();
  await expect(page.getByText(`Fred F${tag}`)).toHaveCount(0);
  await ctx.close();
});

test('a plan of a month goes into the roster as a whole', async ({ browser }) => {
  const tag = (Date.now() % 1e6).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  await createPerson(browser, `Mona M${tag}`);
  const ctx = await ownerContext(browser, { width: 360, height: 800 });
  const page = await ctx.newPage();
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  // November 2027 begins on a Monday
  const days = Array.from({ length: 30 }, (_, i) => i);
  await page.getByLabel('Mitarbeiterliste').fill(`November 2027\nName\t${days.map((i) => i + 1).join('\t')}\nMona M${tag}\t${days.map((i) => (i % 7 > 2 ? '' : i < 7 ? '8-16' : '10-18')).join('\t')}`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByLabel('Woche im Plan')).toContainText('(nicht alle Tage)');
  const week = page.getByTestId('staff-week');
  await expect(week.getByRole('button', { name: /^Alle \d Wochen eintragen$/ })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/monat.png`, fullPage: true });
  await week.getByRole('button', { name: /^Alle/ }).click();
  await expect(week.getByRole('listitem').last()).toHaveText('Woche ab 29.11.2027: 2 Schichten');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/monat-fertig.png`, fullPage: true });
  await week.getByRole('link', { name: 'Woche ab 29.11.2027' }).click();
  await expect(page.getByText(`Mona M${tag}`).first()).toBeVisible();
  // without any date the page asks from when on
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`Name\tMo\tDi\tMi\tMo\tDi\tMi\nMona M${tag}\t8-16\t8-16\t\t10-18\t10-18\t`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await page.getByLabel('Der Plan beginnt in der Woche mit dem').fill('2028-02-09');
  await expect(page.getByLabel('Woche im Plan')).toContainText('ab 14.2.2028');
  await week.getByRole('button', { name: 'Alle 2 Wochen eintragen' }).click();
  await expect(week.getByRole('listitem')).toHaveText(['Woche ab 7.2.2028: 2 Schichten', 'Woche ab 14.2.2028: 2 Schichten']);
  await ctx.close();
});

test('the list for the next season brings back whoever was there before', async ({ browser }) => {
  const tag = (Date.now() % 1e6).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  const last = await createPerson(browser, `Saskia S${tag}`, { weeklyMinutes: 2880, workDays: [1, 2, 3, 4, 5, 6], vacationDaysPerYear: 30, startDate: '2024-12-05', endDate: '2025-04-13' });
  const ctx = await ownerContext(browser, { width: 360, height: 800 });
  const page = await ctx.newPage();
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`Name;E-Mail;Beginn;Saisonende\nSaskia S${tag};${last.email};4.12.2028;15.4.2029`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-summary')).toHaveText('1 Person kommt wieder');
  await expect(page.getByText('Wann arbeiten diese Leute?')).toBeHidden();
  await expect(page.getByTestId('staff-back')).toContainText('1 Person war schon einmal bei euch');
  await expect(page.getByText('ab 4.12.2028 wieder, war bis 13.4.2025 da · befristet bis 15.4.2029')).toBeVisible();
  await expect(page.getByText('48:00 h, Mo–Sa, 30 Tage Urlaub')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  await page.getByLabel(/^Bei Befristeten gleich den Austritt eintragen/).check();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/saison.png`, fullPage: true });
  await page.getByRole('button', { name: '1 Person wieder eintragen' }).click();
  await expect(page.getByTestId('staff-summary')).toContainText('1 Person wieder eingetragen');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/saison-fertig.png`, fullPage: true });
  await page.goto(`/admin/mitarbeiter/${last.id}?tab=stammdaten`);
  await expect(page.getByLabel('Eintritt', { exact: true })).toHaveValue('2028-12-04');
  await expect(page.getByLabel('Austritt (optional)', { exact: true })).toHaveValue('2029-04-15');
  await ctx.close();
});

test('staff list typed with dashes: a free contract brings no vacation', async ({ browser }) => {
  const ctx = await ownerContext(browser, { width: 360, height: 800 });
  const page = await ctx.newPage();
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill('NAME - VERTRAG - STD - WANN\nHr. Patrick Ottmann - Angestellt - 30h - Do - So\nFr. Sina Voglsang - freie Dienstnehmerin - 12h - Fr, Sa, So');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-free')).toContainText('Freier Dienstvertrag oder Werkvertrag: Sina Voglsang.');
  await expect(page.getByRole('button', { name: '2 Personen anlegen' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/frei-import.png`, fullPage: true });
  await ctx.close();
});

test('staff list of a salon: school days and parental leave are entered right after it', async ({ browser }) => {
  const ctx = await ownerContext(browser, { width: 360, height: 800 });
  const page = await ctx.newPage();
  const tag = (Date.now() % 1e6).toString().replace(/\d/g, (d) => 'abcdefghij'[Number(d)]);
  const year = Number(today.slice(0, 4)) + 1;
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`Name\tArbeitszeit\tStunden/Woche\tTelefon\nLea ${tag}\tDi-Sa, Berufsschule Mi\t40\t\nAnna ${tag}\tFr 9-18\t8\tKarenz bis 15.3.${year}\nYvonne ${tag}\tDi-Fr 9-18, Sa 8-13\t38,5\t`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByText('Berufsschule jeden Mi (nach dem Anlegen mit einem Klick einzutragen)')).toBeVisible();
  await expect(page.getByText('mit rund 38 Min Pause an Tagen über 6 h')).toBeVisible();
  await page.getByRole('button', { name: '3 Personen anlegen' }).click();
  const away = page.getByTestId('staff-away');
  await expect(away.getByRole('listitem')).toHaveCount(2);
  await expect(away.getByLabel(`Anna ${tag}: bis`)).toHaveValue(`${year}-03-15`);
  // the year of school ends sooner than a year from now, whatever the day is
  await away.getByLabel(`Lea ${tag}: bis`).fill(addDays(today, 60));
  await away.getByRole('button', { name: `Berufsschule jeden Mi für Lea ${tag} eintragen` }).click();
  await away.getByRole('button', { name: `Karenz für Anna ${tag} eintragen` }).click();
  await expect(away.getByText('Eingetragen', { exact: true })).toHaveCount(2);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/salon-import.png`, fullPage: true });
  await page.goto('/admin/mitarbeiter');
  await page.getByRole('link', { name: `Anna ${tag}` }).first().click();
  await expect(page.getByText(`15.3.${year}`).first()).toBeVisible();
  // a year of school is one line that opens
  await page.goto('/admin/mitarbeiter');
  await page.getByRole('link', { name: `Lea ${tag}` }).first().click();
  const series = page.getByTestId('absence-series');
  await expect(series.locator('summary')).toContainText('jede Woche Mi');
  await expect(series.getByRole('button', { name: 'Ab hier alle' }).first()).toBeHidden();
  await series.locator('summary').click();
  await expect(series.getByRole('button', { name: 'Ab hier alle' }).first()).toBeVisible();
  if (process.env.SHOT) await series.screenshot({ path: `${process.env.SHOT}/salon-serie.png` });
  await ctx.close();
});

test('the phone says from when on one may work again where the next shift would be too early', async ({ page, browser }) => {
  const p = await createPerson(browser, 'Rita Ruhe');
  const office = await ownerContext(browser);
  const night = restAtThisHour(today, new Intl.DateTimeFormat('de-AT', { timeZone: 'Europe/Vienna', hour: '2-digit', minute: '2-digit' }).format(new Date()));
  const post = async (url: string, data: object) => expect((await office.request.post(url, { data })).ok()).toBe(true);
  await post('/api/entries', { userId: p.id, date: night.worked, start: night.from, end: night.to, breakMinutes: 30, type: 'work', location: 'office', projectId: null });
  await post('/api/admin/shifts', { action: 'upsert', shift: { userId: p.id, date: night.planned, start: night.start, end: night.end, breakMinutes: 0 } });
  await post('/api/admin/shifts', { action: 'publish', monday: weekStart(night.planned), force: true, notify: false });
  await office.close();
  await login(page, p.email);
  await page.goto('/app');
  const hint = page.getByText('Ruhezeit: Bitte fang erst ab');
  await expect(hint).toContainText(`${night.until} wieder an.`);
  await page.waitForLoadState('networkidle');
  await page.getByTestId('timer-start').click();
  await expect(page.getByTestId('timer-stop')).toBeVisible();
  await expect(hint).toHaveCount(0);
});

test('a guard has normal days of twelve hours, entered with the contract', async ({ browser }) => {
  const stamp = Date.now() % 1e6;
  const person = await createPerson(browser, `Wanda Wache ${stamp}`, { weeklyMinutes: 2880, gleitzeit: false, startDate: '2026-01-01', trackingStart: '2026-01-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  for (const date of ['2026-04-07', '2026-04-08']) expect((await owner.request.post('/api/entries', { data: { userId: person.id, date, start: '06:00', end: '18:30', breakMinutes: 30, type: 'work', location: 'office' }, headers: HEADERS })).ok()).toBe(true);
  const page = await owner.newPage();
  page.on('dialog', (d) => d.accept());
  const overtime = async () => {
    await page.goto(`/admin/mitarbeiter/${person.id}?m=2026-04`);
    await page.waitForLoadState('networkidle');
    return page.getByText('Überstunden', { exact: true }).first().locator('..').innerText();
  };
  expect(await overtime()).not.toMatch(/\n0:00 h/);
  await page.goto(`/admin/mitarbeiter/${person.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel(/Viel Arbeitsbereitschaft/).check();
  await page.getByLabel('Überstunden in der Woche erst nach').fill('70');
  await page.getByLabel('Korrektur: Die bisherige Angabe war falsch').check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('eine Zahl von 40 bis 60')).toBeVisible();
  await page.getByLabel('Überstunden in der Woche erst nach').fill('48');
  if (process.env.SHOT) await page.getByLabel(/Viel Arbeitsbereitschaft/).scrollIntoViewIfNeeded();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/arbeitsbereitschaft.png` });
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(await overtime()).toMatch(/\n0:00 h/);
  await owner.close();
});

test('long weeks of the season are normal hours once averaging is in the contract', async ({ browser }) => {
  const person = await createPerson(browser, `Gerda Garten ${Date.now() % 1e6}`, { weeklyMinutes: 2340, gleitzeit: false, startDate: '2026-01-01', trackingStart: '2026-01-01' });
  const owner = await ownerContext(browser, { width: 360, height: 740 });
  for (const day of [13, 14, 15, 16, 17]) expect((await owner.request.post('/api/entries', { data: { userId: person.id, date: `2026-04-${day}`, start: '07:00', end: '16:30', breakMinutes: 30, type: 'work', location: 'field' }, headers: HEADERS })).ok()).toBe(true);
  const page = await owner.newPage();
  page.on('dialog', (d) => d.accept());
  const overtime = async () => {
    await page.goto(`/admin/mitarbeiter/${person.id}?m=2026-04`);
    await page.waitForLoadState('networkidle');
    return page.getByText('Überstunden', { exact: true }).first().locator('..').innerText();
  };
  expect(await overtime()).not.toMatch(/\n0:00 h/);
  await page.goto(`/admin/mitarbeiter/${person.id}?tab=stammdaten`);
  await page.waitForLoadState('networkidle');
  await page.getByLabel(/Durchrechnung: lange und kurze/).check();
  await page.getByLabel('Normale Woche bis').fill('55');
  await page.getByLabel('Korrektur: Die bisherige Angabe war falsch').check();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('eine Zahl von 38 bis 50')).toBeVisible();
  await page.getByLabel('Normale Woche bis').fill('45');
  if (process.env.SHOT) await page.getByLabel(/Durchrechnung: lange und kurze/).scrollIntoViewIfNeeded();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/durchrechnung.png` });
  // flexitime has limits of its own, both together make no sense
  await page.getByLabel(/Gleitzeitvereinbarung/).check();
  await expect(page.getByLabel(/Durchrechnung: lange und kurze/)).toHaveCount(0);
  await page.getByLabel(/Gleitzeitvereinbarung/).uncheck();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(await overtime()).toMatch(/\n0:00 h/);
  await owner.close();
});

test('a trainer with a free contract sees hours, and neither a target nor an account', async ({ browser, baseURL }) => {
  const name = `Kim Kurs ${Date.now() % 1e6}`;
  const { id, email } = await createPerson(browser, name, { weeklyMinutes: 0 });
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${id}?tab=stammdaten`);
  const box = page.getByRole('checkbox', { name: /Freier Dienstvertrag oder Werkvertrag/ });
  if (!(await box.isVisible())) await page.getByText('Zeiterfassung ab, geringfügig, fallweise').click();
  await box.check();
  await page.getByLabel('Urlaubsanspruch (Arbeitstage/Jahr)').fill('0');
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Gespeichert').first()).toBeVisible();
  const today = localDate(new Date());
  expect((await owner.request.post('/api/entries', { data: { userId: id, date: today, start: '00:00', end: '00:01', breakMinutes: 0, type: 'work', location: 'office' } })).ok()).toBe(true);

  const own = await browser.newContext({ baseURL, viewport: { width: 360, height: 740 } });
  const phone = await own.newPage();
  await login(phone, email);
  for (const [p, path] of [[page, `/admin/mitarbeiter/${id}`], [phone, '/app/monat'], [phone, '/app/woche'], [phone, '/app']] as const) {
    await p.goto(path);
    const main = p.getByRole('main');
    await expect(main).toContainText('0:01 h');
    await expect(main).not.toContainText(/Soll|Saldo|Zeitkonto|Überstunden|Differenz/i);
    if (process.env.SHOT) await p.screenshot({ path: `${process.env.SHOT}/frei${path.replace(/\W|[0-9a-f-]{36}/g, '_')}.png`, fullPage: true });
  }
  await phone.goto('/app/profil');
  await expect(phone.getByRole('main')).not.toContainText('Wochenstunden');
  await own.close();
  await owner.close();
});

test('somebody hired by the day: the office sees which days to register, and ticks them', async ({ browser, baseURL }) => {
  const name = `Fanny Fallweise ${Date.now() % 1e6}`;
  const { id, email } = await createPerson(browser, name, { weeklyMinutes: 0, targetMode: 'plan' });
  const owner = await ownerContext(browser);
  const page = await owner.newPage();
  await page.goto(`/admin/mitarbeiter/${id}?tab=stammdaten`);
  const more = page.getByText('Zeiterfassung ab, geringfügig, fallweise');
  if (!(await page.getByRole('checkbox', { name: /Fallweise beschäftigt/ }).isVisible())) await more.click();
  await page.getByRole('checkbox', { name: /Fallweise beschäftigt/ }).check();
  await page.getByRole('button', { name: 'Speichern', exact: true }).click();
  await expect(page.getByText('Gespeichert').first()).toBeVisible();

  const week = localDate(new Date(Date.now() + 7 * 86400_000));
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: id, date: week, start: '16:00', end: '22:00', breakMinutes: 0, location: 'office', note: 'Treffpunkt Hintereingang' } } })).ok()).toBe(true);
  // beyond the two weeks the office is shown
  const after = localDate(new Date(Date.now() + 15 * 86400_000));
  expect((await owner.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId: id, date: after, start: '17:00', end: '23:00', breakMinutes: 0, location: 'office', note: 'Weißes Hemd' } } })).ok()).toBe(true);
  const mondayOf = (d: string) => localDate(new Date(new Date(`${d}T12:00:00`).getTime() - ((new Date(`${d}T12:00:00`).getDay() + 6) % 7) * 86400_000));
  const monday = mondayOf(week);
  for (const m of [monday, mondayOf(after)]) expect((await owner.request.post('/api/admin/shifts', { data: { action: 'publish', monday: m, force: true, notify: false } })).ok()).toBe(true);

  // nobody is a contract of 0 hours in the roster
  await page.goto(`/admin/dienstplan?w=${monday}`);
  await expect(page.getByRole('row').filter({ hasText: name }).first()).toContainText('fallweise');

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto('/admin');
  const day = page.getByTestId('casual').getByRole('listitem').filter({ hasText: name });
  await expect(day).toContainText('ab 16:00');
  if (process.env.SHOT) await day.screenshot({ path: `${process.env.SHOT}/fallweise-tag.png` });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await day.getByRole('button', { name: /angemeldet$/ }).click();
  await expect(page.getByText(/\d Person(en)? für/)).toBeVisible();
  await expect(day).toHaveCount(0);
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(day).toBeVisible();

  // the phone of that person: when, and what to know, instead of a time account nobody keeps
  const own = await browser.newContext({ baseURL, viewport: { width: 360, height: 740 } });
  const phone = await own.newPage();
  await login(phone, email);
  await phone.goto('/app');
  const main = phone.getByRole('main');
  await expect(main).toContainText('Treffpunkt Hintereingang');
  await expect(phone.getByTestId('later-shifts').getByRole('listitem')).toHaveCount(1);
  await expect(phone.getByTestId('later-shifts').getByRole('listitem')).toContainText('17:00–23:00');
  await expect(phone.getByTestId('later-shifts').getByText('Weißes Hemd')).toBeVisible();
  await expect(main).toContainText('Dieser Monat');
  await expect(main).not.toContainText('Zeitkonto');
  await expect(main).not.toContainText('Urlaub offen');
  if (process.env.SHOT) await phone.screenshot({ path: `${process.env.SHOT}/fallweise-person.png`, fullPage: true });
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBe(0);
  await own.close();
  await owner.close();
});
