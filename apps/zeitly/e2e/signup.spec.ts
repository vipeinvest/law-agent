import { readFileSync, writeFileSync } from 'node:fs';
import ExcelJS from 'exceljs';
import { expect, test, type Page } from '@playwright/test';
import { setOffline } from './offline';
import { signIn } from './sign-in';
import { holidayMap } from '../src/domain/holidays';
import { addDays, isoWeekday, toISODate } from '../src/domain/time';

test('a company registers itself and sees its first steps', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toContainText('Die Arbeitszeiten deiner Leute');
  for (const width of [320, 390, 768, 1280]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), `${width} px`).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('link', { name: '30 Tage kostenlos testen' }).first().click();
  await expect(page.getByRole('heading', { name: 'Firma registrieren' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Firma', { exact: true }).fill('Tischlerei Holzer GmbH');
  await page.getByLabel('Dein Name').fill('Eva Holzer');
  await page.getByLabel('Deine E-Mail-Adresse').fill('eva@holzer-tischlerei.at');
  await page.getByLabel('andere').check();
  await page.getByLabel('Stunden pro Woche').fill('39');
  await page.getByLabel('auch am Wochenende').check();
  await expect(page.getByText('Du planst die Tage im Dienstplan')).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/registrieren.png`, fullPage: true });
  await page.getByLabel('Montag bis Freitag').check();
  await expect(page.getByRole('button', { name: 'Weiter' })).toBeDisabled();
  await page.getByLabel(/Ich registriere mich für ein Unternehmen/).check();
  await page.getByRole('button', { name: 'Weiter' }).click();
  const code = (await page.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0];
  // the phone loads the page anew while the mail app is open
  await page.reload();
  await expect(page.getByLabel('6-stelliger Code')).toBeVisible();
  await expect(page.getByText('eva@holzer-tischlerei.at')).toBeVisible();
  // a wrong code is refused and the right one still works
  await page.getByLabel('6-stelliger Code').fill(String((Number(code) + 1) % 1_000_000).padStart(6, '0'));
  await page.getByRole('button', { name: 'Firma anlegen' }).click();
  await expect(page.getByText('Der Code ist nicht korrekt.')).toBeVisible();
  await page.getByLabel('6-stelliger Code').fill(code);
  await page.getByRole('button', { name: 'Firma anlegen' }).click();
  await page.waitForURL('**/admin');

  const steps = page.getByTestId('start-steps');
  await expect(steps.getByRole('listitem')).toHaveCount(7);
  await expect(steps.locator('[data-done=true]')).toHaveCount(0);
  await expect(page.getByTestId('trial-banner')).toHaveCount(0); // the end is far away
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // nobody is there yet: no zeros and no empty table
  await expect(page.getByText('Noch niemand im Team')).toBeVisible();
  await expect(page.getByText(/Monatsübersicht/)).toHaveCount(0);
  // the steps can be taken in any order, and the two entries are filled in right here
  await page.waitForLoadState('networkidle');
  await expect(steps.getByRole('link', { name: 'Mitarbeiter anlegen: öffnen' })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/schritte.png`, fullPage: true });
  await steps.getByText('Firmendaten ergänzen').click();
  await expect(steps.getByLabel('Firma laut Firmenbuch oder Gewerbeschein')).toHaveValue('Tischlerei Holzer GmbH');
  await steps.getByLabel('Adresse').fill('Dorfplatz 1, 5020 Salzburg');
  await steps.getByRole('button', { name: 'Speichern' }).click();
  await expect(steps.locator('[data-done=true]')).toHaveText([/Firmendaten ergänzen/]);
  await steps.getByText('Lohnverrechnung eintragen').click();
  await steps.getByLabel('E-Mail der Lohnverrechnung oder Steuerberatung').fill('lohn@kanzlei.at');
  await steps.getByRole('button', { name: 'Speichern' }).click();
  await expect(steps.locator('[data-done=true]')).toHaveCount(2);
  // people with 40 hours in a company with 39: the list says what comes of it, and one tap puts it right
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  // the full week of the list is offered, and the season ends with the work
  await page.getByLabel('Mitarbeiterliste').fill('Name\tWochenstunden\tSaison bis\tStundenlohn\nAnna Lang\t39,5\t30.11.2031\t17,20');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByRole('button', { name: 'Bei uns sind 39,5 Stunden Vollzeit' })).toBeVisible();
  await expect(page.getByTestId('staff-papers')).toHaveCount(0);
  // a column more does not open the list of all fields, only a tap does
  await expect(page.getByTestId('staff-unused')).toContainText('Nicht übernommen: „Stundenlohn“.');
  await expect(page.getByLabel('Befristet bis')).toBeHidden();
  await page.getByRole('button', { name: 'ordne es zu' }).click();
  await expect(page.getByLabel('Befristet bis')).toBeVisible();
  await expect(page.getByLabel(/Bei Befristeten gleich den Austritt eintragen/)).toBeChecked();
  // shares with the times next to them say how long the full week is
  await page.getByLabel('Mitarbeiterliste').fill('Name\tAusmaß\tDienstzeit\nAnna Lang\t75 %\tMo-Fr 7-13\nBert Kurz\t100 %\tMo-Fr');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-longer')).toContainText('Die Zeiten von Anna Lang passen aber zu 40:00 h Vollzeit.');
  await page.getByLabel('Mitarbeiterliste').fill('Name\tWochenstunden\tArbeitstage\tUrlaubsanspruch\nAnna Lang\t40\tMo-Fr\t25\nBert Kurz\t20\tMo-Mi\t25\nCora Zehn\t7/10 Dienst\tMo-Fr\t25');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-longer')).toContainText('Anna Lang hat mehr als 39:00 h pro Woche im Vertrag.');
  await expect(page.getByTestId('staff-longer')).toContainText('Anteile wie 50 % oder 7/10 sind von 39:00 h gerechnet, der Vollzeit bei euch.');
  await expect(page.getByRole('cell', { name: '27:18 h', exact: true })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/liste-40.png`, fullPage: true });
  // 25 days for everybody are counted on five days a week, not on the three of this person
  const vacation = page.getByTestId('staff-vacation');
  await expect(vacation).toContainText('Bert Kurz arbeitet an 3 Tagen in der Woche und hat in der Liste 25 Urlaubstage. Das wären 8,3 Wochen Urlaub.');
  await page.getByRole('button', { name: '3 Personen anlegen' }).click();
  await expect(page.getByText('Bitte angeben, wie die Urlaubstage in der Liste gezählt sind.')).toBeVisible();
  await vacation.getByLabel('Für alle auf fünf Tage in der Woche: Bert Kurz bekommt 15 Tage').check();
  await expect(page.getByRole('cell', { name: '15', exact: true })).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/liste-urlaub.png`, fullPage: true });
  await page.getByRole('button', { name: 'Bei uns sind 40 Stunden Vollzeit' }).click();
  await expect(page.getByTestId('staff-longer')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: '28:00 h', exact: true })).toBeVisible();
  await expect(page.getByText('Wo nichts steht, gelten 40:00 h pro Woche')).toBeVisible();
  // this company goes on with 39
  expect((await page.request.patch('/api/admin/org', { data: { rules: { normalWeeklyMinutes: 2340, fullTimeWeeklyMinutes: 2340, overtimeThresholdWeeklyMinutes: 2340 } } })).ok()).toBe(true);
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  // the trade brings its allowances along
  await steps.getByText('Branche wählen').click();
  await steps.getByRole('button', { name: 'Gastronomie oder Hotel' }).click();
  await expect(steps.getByLabel('Nachtarbeitszuschlag für eine ganze Nacht (€)')).toBeVisible();
  await expect(steps.getByLabel('Bei uns wird auch am Wochenende gearbeitet')).toBeChecked();
  await steps.getByRole('button', { name: 'Handel' }).click();
  await expect(steps.getByText(/Gezählt wird: Mo–Fr 18:30 bis 20 Uhr/)).toBeVisible();
  await expect(steps.getByText(/Bei 38,5 Wochenstunden sind die Stunden bis 40 Mehrarbeit/)).toBeVisible();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/branche.png`, fullPage: true });
  await steps.getByRole('button', { name: 'Speichern' }).click();
  await expect(steps.getByText('Handel. 3 Zulagen werden mitgezählt. Ändern kannst du sie unter „Export“, den Beginn der Überstunden (nach 40 Stunden) unter „Einstellungen“.')).toBeVisible();
  await expect(steps.locator('[data-done=true]')).toHaveCount(3);
  // a rule for overtime is there from the start, and somebody has to have seen it
  await steps.getByText('Überstunden regeln').click();
  await expect(steps.getByLabel('Auszahlen')).toBeChecked();
  await steps.getByLabel('Als Zeitausgleich gutschreiben').check();
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/ueberstunden-schritt.png`, fullPage: true });
  await steps.getByRole('button', { name: 'Speichern' }).click();
  await expect(steps.getByText('Überstunden werden als Zeit gutgeschrieben, mit Zuschlag.')).toBeVisible();
  await expect(steps.locator('[data-done=true]')).toHaveCount(4);
  // people first, invitations later with one click
  await page.request.post('/api/admin/users', { data: { email: 'max@holzer-tischlerei.at', name: 'Max Holzer', role: 'employee', employment: { weeklyMinutes: 2340, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false }, sendInvite: false, sendOnboarding: false } });
  await page.goto('/admin/mitarbeiter');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('1 Person hat noch keine Einladung bekommen.')).toBeVisible();
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Alle einladen' }).click();
  await expect(page.getByText('noch keine Einladung')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'nochmals senden' })).toBeVisible();
  await page.goto('/admin');
  await expect(steps.locator('[data-done=true]')).toHaveCount(6);
  await expect(page.getByText('Monatsübersicht')).toBeVisible();
  // where the target time comes from the roster, the first one belongs to the start
  expect((await page.request.patch('/api/admin/org', { data: { rules: { defaultByRoster: true } } })).ok()).toBe(true);
  await page.reload();
  await expect(steps.getByText('Ersten Dienstplan veröffentlichen')).toBeVisible();
  await page.request.post('/api/admin/users', { data: { email: null, name: 'Pia Plan', role: 'employee', employment: { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], targetMode: 'plan', recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false }, sendInvite: false, sendOnboarding: false } });
  await page.goto('/admin/mitarbeiter');
  await expect(page.getByTestId('roster-hint')).toContainText('Bei 1 Person');
  // the owner works shifts too
  await page.goto('/admin/dienstplan');
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('main').getByText('Eva Holzer')).toHaveCount(0);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Mich selbst einplanen' }).click();
  await expect(page.getByRole('main').getByText('Eva Holzer').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mich selbst einplanen' })).toHaveCount(0);
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Ausblenden' }).click();
  await expect(steps).toHaveCount(0);

  // from the trial to the contract, without writing to anybody
  const shot = async (name: string) => void (process.env.SHOT && (await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true })));
  await page.goto('/admin/einstellungen#vertrag');
  await page.locator('#vertrag').getByRole('link', { name: 'Bestellen' }).click();
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Firma laut Rechnung')).toHaveValue('Tischlerei Holzer GmbH');
  await expect(page.getByLabel('Anschrift')).toHaveValue('Dorfplatz 1, 5020 Salzburg');
  await page.getByLabel('UID-Nummer').fill('ATU1234');
  await page.getByRole('button', { name: 'Kostenpflichtig bestellen' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'UID-Nummer' })).toBeVisible();
  await page.getByLabel('UID-Nummer').fill('atu 1234 5678');
  await page.getByRole('checkbox').check();
  await shot('bestellen');
  await page.getByRole('button', { name: 'Kostenpflichtig bestellen' }).click();
  await expect(page.getByTestId('order-state')).toContainText('bestätigen sie per E-Mail');
  await expect(page.getByText('ATU12345678')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot('bestellt');
});

test('after signing in only paths of the app are opened', async ({ page }) => {
  await page.goto('/login?next=//example.org');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('E-Mail-Adresse').fill('lukas.brandstaetter@steinerfood.com');
  await page.getByRole('button', { name: 'Code anfordern' }).click();
  const code = (await page.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0];
  await page.reload();
  await expect(page.getByText('lukas.brandstaetter@steinerfood.com')).toBeVisible();
  await page.getByLabel('6-stelliger Code').fill(code);
  await page.getByRole('button', { name: 'Anmelden' }).click();
  await page.waitForURL('**/app');
  expect(await page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('zt:step')))).toEqual([]);
});

test('a client registers through the link of the payroll office and is in its list', async ({ browser, baseURL }) => {
  const open = async () => {
    const ctx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 } });
    return ctx.newPage();
  };
  const shot = async (page: Page, name: string) => void (process.env.SHOT && (await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true })));
  const register = async (page: Page, firm: string, name: string, email: string) => {
    await page.getByLabel('Firma', { exact: true }).fill(firm);
    await page.getByLabel('Dein Name').fill(name);
    await page.getByLabel('Deine E-Mail-Adresse').fill(email);
    await page.getByLabel(/Ich registriere mich für ein Unternehmen/).check();
    await page.getByRole('button', { name: 'Weiter' }).click();
  };
  const confirm = async (page: Page) => {
    await page.getByLabel('6-stelliger Code').fill((await page.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0]);
    await page.getByRole('button', { name: 'Firma anlegen' }).click();
    await page.waitForURL('**/admin');
  };
  // an office of its own: the one of the demo data is counted by other tests, which may run at the same time
  const office = await open();
  await office.goto('/registrieren');
  await office.waitForLoadState('networkidle');
  await register(office, 'Kanzlei Muster', 'Lena Lohn', 'lena@kanzlei-muster.at');
  await confirm(office);
  await office.goto('/firmen');
  await office.waitForLoadState('networkidle');
  const invite = office.getByTestId('invite-clients');
  const link = await invite.getByLabel('Dein Einladungslink').inputValue();
  await expect(invite.getByRole('link', { name: 'E-Mail schreiben' })).toHaveAttribute('href', new RegExp(`^mailto:.*${encodeURIComponent(new URL(link).search)}`));
  expect(await office.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await invite.getByRole('button', { name: 'Namen ändern' }).click();
  await invite.getByLabel('Name, den deine Klienten lesen').fill('Steuerberatung Muster');
  await invite.getByRole('button', { name: 'Speichern' }).click();
  await expect(invite).toContainText('liest: Steuerberatung Muster (lena@kanzlei-muster.at)');
  await shot(office, 'klienten');
  await office.goto(new URL(link).pathname + new URL(link).search); // the own link, signed in
  await expect(office.getByText(/Du bist gerade als .* angemeldet/)).toBeVisible();
  await office.goto('/firmen');

  const page = await open();
  await page.goto('/registrieren?lohn=falsch');
  await expect(page.getByText('Der Einladungslink gilt nicht mehr.')).toBeVisible();
  await page.goto(new URL(link).pathname + new URL(link).search);
  await page.waitForLoadState('networkidle');
  const ask = page.getByTestId('adviser');
  await expect(ask).toContainText('Steuerberatung Muster (lena@kanzlei-muster.at)');
  await register(page, 'Malerei Pichler', 'Paul Pichler', 'paul@malerei-pichler.at');
  await expect(page.getByRole('alert').filter({ hasText: 'Bitte wählen' })).toBeVisible(); // nobody gets access without being told so
  await ask.getByLabel('Ja').check();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, 'registrieren-link');
  await page.getByRole('button', { name: 'Weiter' }).click();
  await confirm(page);
  await expect(page.locator('[data-testid=start-steps] li').filter({ hasText: 'Mitarbeiter anlegen' })).toHaveAttribute('data-done', 'false'); // whoever does the wages is not staff

  await office.reload();
  const firm = office.getByTestId('firm').filter({ hasText: 'Malerei Pichler' });
  await expect(firm.getByRole('button', { name: 'Malerei Pichler ist nicht meine Firma' })).toBeVisible();
  await shot(office, 'firma-neu');
  await firm.getByRole('button', { name: 'Malerei Pichler öffnen' }).click();
  await office.waitForURL(/admin/);
  await expect(office.getByRole('banner').getByText('Malerei Pichler')).toBeVisible();

  // the owner stops trying it out, and thinks better of it
  await page.goto('/admin/einstellungen#firma-loeschen');
  await page.waitForLoadState('networkidle');
  const closing = page.locator('#firma-loeschen');
  await closing.getByRole('button', { name: 'Firma löschen …' }).click();
  await expect(closing.getByRole('button', { name: 'In 30 Tagen löschen' })).toBeDisabled();
  await closing.getByLabel('Zur Bestätigung den Namen eingeben: Malerei Pichler').fill('malerei pichler');
  await shot(page, 'firma-loeschen');
  await closing.getByRole('button', { name: 'In 30 Tagen löschen' }).click();
  await expect(page.getByTestId('closing-banner')).toContainText(/Malerei Pichler wird am \d+\.\d+\.\d+ mit allen Daten aus Fairhours gelöscht/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot(page, 'firma-vorgemerkt');
  await office.reload();
  await expect(office.getByTestId('closing-banner')).toContainText('Lade vorher herunter, was du brauchst.'); // everybody sees it
  await closing.getByRole('button', { name: 'Löschung zurücknehmen' }).click();
  await expect(page.getByTestId('closing-banner')).toHaveCount(0);
});

test('a visitor checks a timesheet, and nothing of it leaves the browser', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  await page.goto('/stundencheck');
  await page.waitForLoadState('networkidle');
  const sent: string[] = [];
  page.on('request', (r) => sent.push(`${r.method()} ${r.url()} ${r.postData() ?? ''}`));
  const list = page.getByLabel('Stundenliste', { exact: true });
  await list.fill('Name\tTag\tVon\tBis\tPause\nAnna Geheim\t2\t7:00\t16:00\t30\nAnna Geheim\t3\t7:00\t21:00\t60\nPaul Klein\t2\t8:00\t12:00\t');
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await expect(page.getByRole('heading', { name: 'Welcher Monat ist das?' })).toBeFocused();
  await page.getByLabel('Monat der Liste').fill('2026-11');
  await page.getByRole('button', { name: 'Mit diesem Monat prüfen' }).click();
  await expect(page.getByRole('heading', { name: 'An 1 von 3 Arbeitstagen passt etwas nicht' })).toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: 'Di, 3.11.' })).toContainText('13:00 Stunden gearbeitet, erlaubt sind höchstens 12');
  await expect(page.locator('summary').filter({ hasText: 'Paul Klein' })).toContainText('1 Tag, 4:00');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(sent.filter((r) => !/^GET \S+\/(_next\/static\/\S+|registrieren\?_rsc=\w+) $/.test(r))).toEqual([]);
  // on paper: the result with every person, nothing else, and afterwards the page is as before
  const paul = page.locator('details').filter({ hasText: 'Paul Klein' });
  await expect(paul).not.toHaveAttribute('open');
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')));
  await expect(paul.getByRole('row').filter({ hasText: 'Mo, 2.11.' })).toBeVisible();
  await expect(page.getByText(/^Stundenliste, geprüft am .+\/stundencheck$/)).toBeVisible();
  await expect(page.getByText('Das Ergebnis ersetzt keine Rechtsberatung')).toBeVisible();
  await expect(list).toBeHidden();
  await expect(page.getByRole('link')).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')));
  await page.emulateMedia({ media: null });
  await expect(paul).not.toHaveAttribute('open');
  // another list starts anew
  await list.fill('02.11.2026 7:00-16:00 30 min');
  await expect(page.locator('#result')).toHaveCount(0);
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await expect(page.getByRole('heading', { name: 'Kein Verstoß gefunden', exact: true })).toBeVisible();
  // what was read stands above, with the year, and what was not
  await list.fill('07.11.2026 8:00-14:00\n08.11.2026 8:00-14:00 30 min\n09.11.2026 7::00-15:00');
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await expect(page.getByTestId('read')).toHaveText('Gelesen: 2 Tage, 7.11.2026 bis 8.11.2026, 1 Zeile nicht gelesen');
  await expect(page.getByText('An 1 von 2 Arbeitstagen passt etwas nicht')).toBeVisible();
  // the result follows the way the company works
  await page.getByLabel(/regelmäßig am Wochenende/).check();
  await expect(page.getByText('Kein Verstoß gefunden, aber etwas zum Nachsehen')).toBeVisible();
  await list.fill('02.11.2026 7:00-15:00\n02.11.2026 8:00-16:00');
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await expect(page.getByRole('heading', { name: 'Sind das mehrere Personen?' })).toBeVisible();
  await page.getByRole('button', { name: 'Alles gehört zu einer Person' }).click();
  await expect(page.getByRole('heading', { name: 'An 1 von 1 Arbeitstag passt etwas nicht' })).toBeVisible();
  // names it does not know: a short rest between two people is none
  await page.getByLabel('Stundenliste', { exact: true }).fill('Kovács Zsófia\nDatum\tVon\tBis\n2.11.2026\t17:00\t23:00\nXhevdet Krasniqi\nDatum\tVon\tBis\n3.11.2026\t6:00\t12:00');
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await expect(page.getByRole('heading', { name: 'Sind das Personen?' })).toBeVisible();
  await expect(page.getByText('In der Liste steht „Kovács Zsófia“, „Xhevdet Krasniqi“.')).toBeVisible();
  await page.getByRole('button', { name: 'Nein' }).click();
  await expect(page.getByRole('heading', { name: 'An 1 von 2 Arbeitstagen passt etwas nicht' })).toBeVisible();
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await page.getByRole('button', { name: 'Ja, das sind Personen' }).click();
  await expect(page.getByTestId('read')).toContainText('2 Personen');
  await expect(page.getByRole('heading', { name: 'Kein Verstoß gefunden', exact: true })).toBeVisible();
  await ctx.close();
});

/** A timesheet as a file, with the days as Excel stores them. */
async function timesheet(name: string, headings: string[], ...rows: Array<Array<string | number>>) {
  const wb = new ExcelJS.Workbook();
  wb.addWorksheet('Hinweise').addRow(['Bitte täglich ausfüllen']);
  const ws = wb.addWorksheet('Tabelle1');
  ws.addRow(headings);
  for (const [day, from, to, ...more] of rows) {
    const row = ws.addRow([day, Number(from) / 24, Number(to) / 24, ...more]);
    row.getCell(1).numFmt = 'dd.mm.yyyy';
    row.getCell(2).numFmt = row.getCell(3).numFmt = 'hh:mm';
  }
  return { name, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', buffer: Buffer.from(await wb.xlsx.writeBuffer()) };
}

test('timesheets are chosen as files, one for each person', async ({ browser, baseURL }) => {
  const H = ['Datum', 'Beginn', 'Ende', 'Pause'];
  const lena = await timesheet('Stunden_Lena_Berger_2026.xlsx', H, [46328, 7, 16, 30], [46329, 7, 21, 60]); // 2 and 3 November
  const paul = await timesheet('Paul Klein.xlsx', H, [46328, 8, 17, 30]);
  const old = { name: 'alt.xls', mimeType: 'application/vnd.ms-excel', buffer: Buffer.from([0xd0, 0xcf, 0x11, 0xe0]) };
  const ctx = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  await page.goto('/stundencheck');
  await page.waitForLoadState('networkidle');
  const sent: string[] = [];
  page.on('request', (r) => r.method() !== 'GET' && sent.push(r.url()));
  await page.getByLabel('Excel-Dateien auswählen').setInputFiles([lena, paul, old]);
  await expect(page.getByTestId('read')).toHaveText('Gelesen: 3 Tage, 2.11.2026 bis 3.11.2026, 2 Personen');
  await expect(page.getByText(/^Nicht gelesen: „alt.xls“, keine Excel- oder CSV-Datei/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'An 1 von 3 Arbeitstagen passt etwas nicht' })).toBeVisible();
  await expect(page.locator('summary').filter({ hasText: 'Lena Berger' })).toContainText('2 Tage');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  expect(sent).toEqual([]);
  await ctx.close();
});

test('the checked list comes along: people and times in the new company', async ({ browser, baseURL }) => {
  const stamp = Date.now();
  const ctx = await browser.newContext({ baseURL, viewport: { width: 390, height: 844 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  await page.goto('/stundencheck');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Stundenliste', { exact: true }).fill('Name\tDatum\tVon\tBis\tPause\nAnna Huber\t02.11.2026\t7:00\t16:00\t30\nAnna Huber\t03.11.2026\t7:00\t15:30\t30\nPaul Klein\t02.11.2026\t22:00\t6:00\t45');
  await page.getByRole('button', { name: 'Liste prüfen' }).click();
  await expect(page.getByText(/Deine Liste kannst du nach der Registrierung/)).toBeVisible();
  await page.getByRole('link', { name: '30 Tage kostenlos testen' }).click();
  await page.getByLabel('Firma', { exact: true }).fill(`Bäckerei ${stamp}`);
  await page.getByLabel('Dein Name').fill('Vera Mehl');
  await page.getByLabel('Deine E-Mail-Adresse').fill(`vera.${stamp}@example.at`);
  await page.getByLabel(/Ich registriere mich für ein Unternehmen/).check();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByLabel('6-stelliger Code').fill((await page.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0]);
  await page.getByRole('button', { name: 'Firma anlegen' }).click();
  await page.waitForURL('**/admin');
  await page.getByTestId('kept-list').getByRole('link', { name: 'Übernehmen' }).click();

  const news = page.getByTestId('new-people');
  for (const n of ['Anna Huber', 'Paul Klein']) await expect(news.getByLabel(`Wer ist „${n}“?`)).toHaveValue('new');
  await expect(page.getByRole('button', { name: '3. Prüfen (Vorschau)' })).toBeDisabled();
  await expect(page.getByText('3 Zeilen mit Zeiten, 2.11.2026 bis 3.11.2026')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await news.getByRole('button', { name: '2 Personen anlegen' }).click();
  await expect(news).toHaveCount(0);
  await page.getByRole('button', { name: '3. Prüfen (Vorschau)' }).click();
  await expect(page.getByTestId('import-result')).toContainText('3 Zeilen importierbar');
  await page.getByRole('button', { name: '4. Importieren' }).click();
  await expect(page.getByTestId('import-result')).toContainText('3 Buchungen importiert');
  await page.goto('/admin');
  await expect(page.getByTestId('start-steps')).toBeVisible();
  await expect(page.getByTestId('kept-list')).toHaveCount(0);

  // a list of one person, without a name and month
  await page.goto('/admin/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Liste mit Zeiten').fill('Tag\tVon\tBis\n4\t8:00\t12:00\n5\t8:00\t12:00');
  await page.getByRole('button', { name: 'Liste lesen' }).click();
  await expect(page.getByText('In der Liste steht nur der Tag.')).toBeVisible();
  await page.getByLabel('Monat der Liste').fill('2026-11');
  await page.getByRole('button', { name: 'Liste lesen' }).click();
  await page.getByLabel('Neue Person anlegen').fill('Rosa Krapfen');
  await page.getByRole('button', { name: 'Person anlegen', exact: true }).click();
  await expect(page.getByLabel('Alle Zeilen gehören zu').locator('option:checked')).toHaveText('Rosa Krapfen');
  await page.getByRole('button', { name: '3. Prüfen (Vorschau)' }).click();
  await expect(page.getByTestId('import-result')).toContainText('2 Zeilen importierbar');

  // other spellings of people the company has, somebody to leave out, and a day of vacation
  await page.getByLabel('Liste mit Zeiten').fill('Name\tDatum\tVon\tBis\nFr. Huber\t9.11.2026\t8:00\t12:00\nPaul\t9.11.2026\t8:00\t12:00\nPaul\t10.11.2026\tUrlaub\nLehrling 1\t9.11.2026\t8:00\t12:00\nLehrling 2\t9.11.2026\t8:00\t12:00');
  await page.getByRole('button', { name: 'Liste lesen' }).click();
  await expect(page.getByText('Ein Tag Urlaub oder Krankenstand steht in der Liste.')).toBeVisible();
  await expect(news.getByLabel('Wer ist „Fr. Huber“?').locator('option:checked')).toHaveText('Anna Huber');
  await expect(news.getByLabel('Wer ist „Paul“?').locator('option:checked')).toHaveText('Paul Klein');
  await news.getByLabel('Wer ist „Lehrling 2“?').selectOption('skip');
  await news.getByRole('button', { name: 'Person anlegen', exact: true }).click();
  await expect(news.getByLabel('Wer ist „Lehrling 1“?')).toHaveCount(0);
  await page.getByRole('button', { name: '3. Prüfen (Vorschau)' }).click();
  await expect(page.getByTestId('import-result')).toContainText('3 Zeilen importierbar');
  await expect(page.getByTestId('import-result').getByRole('cell', { name: 'Anna Huber' })).toBeVisible();

  // the same days twice and no name
  await page.getByLabel('Liste mit Zeiten').fill('16.11.2026 7:00-15:00\n16.11.2026 8:00-16:00');
  await page.getByRole('button', { name: 'Liste lesen' }).click();
  await expect(page.getByText('Dieselben Tage kommen mehrmals vor')).toBeVisible();
  await expect(page.getByTestId('new-people')).toHaveCount(0);

  // titles nobody can tell from places: asked with their names, and one existing person is not taken for two of the list
  await page.getByLabel('Liste mit Zeiten').fill('Kovács\nDatum\tVon\tBis\n16.11.2026\t14:00\t22:00\nKrasniqi\nDatum\tVon\tBis\n17.11.2026\t6:00\t12:00');
  await page.getByRole('button', { name: 'Liste lesen' }).click();
  await expect(page.getByText('In der Liste steht „Kovács“, „Krasniqi“.')).toBeVisible();
  await page.getByRole('button', { name: 'Ja, das sind Personen' }).click();
  await expect(news.getByRole('combobox')).toHaveCount(2);
  await page.getByLabel('Liste mit Zeiten').fill('Name\tDatum\tVon\tBis\nHuber\t16.11.2026\t14:00\t22:00\nAnna\t17.11.2026\t6:00\t12:00');
  await page.getByRole('button', { name: 'Liste lesen' }).click();
  await expect(news.getByLabel('Wer ist „Huber“?')).toHaveValue('');
  await expect(news.getByLabel('Wer ist „Anna“?')).toHaveValue('');
  await expect(page.getByRole('button', { name: '3. Prüfen (Vorschau)' })).toBeDisabled();

  // files, one for each person; a table with projects keeps them, its columns are assigned
  const H = ['Datum', 'Beginn', 'Ende', 'Pause'];
  const chosen = page.getByLabel('Dateien mit Zeiten');
  await chosen.setInputFiles([await timesheet('Stunden_Anna_Huber_2026.xlsx', H, [46342, 7, 16, 30]), await timesheet('Lena Berger.xlsx', H, [46342, 8, 17, 30])]); // 16 November
  await expect(page.getByText('2 Zeilen mit Zeiten, 16.11.2026 bis 16.11.2026')).toBeVisible();
  await expect(news.getByLabel('Wer ist „Lena Berger“?')).toHaveValue('new');
  await expect(news.getByLabel('Wer ist „Anna Huber“?')).toHaveCount(0);
  await news.getByRole('button', { name: 'Person anlegen', exact: true }).click();
  await page.getByRole('button', { name: '3. Prüfen (Vorschau)' }).click();
  await expect(page.getByTestId('import-result')).toContainText('2 Zeilen importierbar');
  await chosen.setInputFiles(await timesheet('projekte.xlsx', ['Datum', 'Beginn', 'Ende', 'Projekt'], [46343, 7, 16, 'P1']));
  await expect(page.getByRole('heading', { name: '2. Spalten zuordnen' })).toBeVisible();
  await expect(news).toHaveCount(0);

  // the list goes with the person who signs out
  await page.evaluate(() => sessionStorage.setItem('zt:step:list', JSON.stringify({ at: Date.now(), value: { text: 'x', month: '' } })));
  await page.goto('/app/profil');
  await page.getByRole('button', { name: 'Abmelden' }).first().click();
  await page.waitForURL('**/login');
  expect(await page.evaluate(() => sessionStorage.getItem('zt:step:list'))).toBeNull();
  await ctx.close();
});

test('the timesheet template can be downloaded without signing in', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('link', { name: 'Excel-Vorlage' }).first().click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('für Österreich, als Excel-Datei');
  await page.addStyleTag({ content: '* { letter-spacing: 0.06em !important; }' }); // the fonts of phones are wider
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  const [file] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /^Excel-Datei \d{4} herunterladen$/ }).click()]);
  expect(file.suggestedFilename()).toMatch(/^stundenliste-20\d\d\.xlsx$/);
  expect((await ctx.request.get('/stundenliste-vorlage/stundenliste-1999.xlsx')).status()).toBe(404);
  await ctx.close();
});

test('a visitor calculates the night supplement of hotels and restaurants', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('link', { name: 'Nachtzuschlag' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('im Gastgewerbe berechnen');
  await page.waitForLoadState('networkidle');
  const sum = page.getByRole('status');
  await expect(sum).toHaveText('28,50 € für 2 Nächte in dieser Woche');
  const row = (day: string) => page.locator(`li[data-day="${day}"]`);
  await expect(row('Samstag')).toContainText('19,00 € zwei Drittel');
  await page.getByLabel('Sonntag, Beginn').fill('05:15');
  await page.getByLabel('Sonntag, Ende').fill('11:00');
  await expect(row('Sonntag')).toContainText('4,75 € ein Sechstel');
  await expect(sum).toHaveText('33,25 € für 3 Nächte in dieser Woche');
  await page.getByLabel('Sonntag, Beginn').fill('05:30');
  await expect(row('Sonntag')).toContainText('Kein Zuschlag, Beginn ab 5:30 Uhr');
  await page.getByLabel('Zuschlag für die ganze Nacht (€)').fill('30');
  await expect(sum).toHaveText('30,00 € für 2 Nächte in dieser Woche');
  await page.getByLabel('Zuschlag für die ganze Nacht (€)').fill('viel');
  await expect(page.getByText('Bitte den Betrag in Euro angeben, z. B. 28,50.')).toBeVisible();
  await page.getByLabel('Zuschlag für die ganze Nacht (€)').fill('28,5');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/nacht-handy.png`, fullPage: true });
  await page.addStyleTag({ content: '* { letter-spacing: 0.06em !important; }' }); // the fonts of phones are wider
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${process.env.SHOT}/nacht-pc.png`, fullPage: true });
  }
  await page.getByRole('button', { name: 'Alle Zeiten leeren' }).click();
  await expect(sum).toHaveText('0,00 € für 0 Nächte in dieser Woche');
  await ctx.close();
});

test('a payroll office tries the import file with its own columns before anybody uses it', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  const sent: string[] = [];
  page.on('request', (r) => void (r.method() !== 'GET' && sent.push(r.url())));
  await page.goto('/');
  await page.getByRole('link', { name: 'Für Lohnbüros' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Nimmt dein Lohnprogramm unsere Datei?');
  await page.waitForLoadState('networkidle');
  await page.addStyleTag({ content: '* { letter-spacing: 0.06em !important; }' }); // the fonts of phones are wider
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);

  const save = page.getByRole('button', { name: 'Importdatei herunterladen' });
  await page.getByRole('button', { name: 'Mit Klientennummer' }).click();
  await save.click();
  await expect(page.getByRole('alert').filter({ hasText: 'Klientennummer' })).toBeFocused();
  await page.getByLabel('Klientennummer', { exact: true }).fill('4711');
  await page.getByLabel('Spalte 6', { exact: true }).selectOption('Name');
  await page.getByLabel('Nummer für Normalstunden').fill('100');
  await page.getByLabel('Personalnummer von Emir Hadžić').fill('88');
  await page.getByRole('checkbox', { name: 'Prämie' }).uncheck();
  const [csv] = await Promise.all([page.waitForEvent('download'), save.click()]);
  expect(csv.suggestedFilename()).toMatch(/^Lohnarten_Muster_20\d\d-\d\d\.csv$/);
  const text = readFileSync(await csv.path()).toString('latin1');
  expect(text).toMatch(/^Klientennummer;Personalnummer;Lohnart;Menge;Monat;Name\r\n/);
  expect(text).toMatch(/^4711;88;100;\d+,\d\d;\d+;Emir Had\x9ei[^;]*\r$/m); // the letter ž of the old Windows code
  expect(text).toMatch(/;007;5000;63,00;/);
  expect(text).not.toContain(';5100;');

  await page.getByRole('button', { name: 'In diesem Browser merken' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Gemerkt' })).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Nummer für Normalstunden')).toHaveValue('100');
  await page.getByRole('button', { name: 'Gemerktes löschen' }).click();
  expect(await page.evaluate(() => localStorage.getItem('zt:lohnformat'))).toBeNull();
  const [xlsx] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', { name: /^Excel-Datei für [JFMASOND]/ }).click()]);
  expect(readFileSync(await xlsx.path()).subarray(0, 2).toString()).toBe('PK');
  expect((await ctx.request.get('/lohnverrechnung/Lohnverrechnung_Muster_2020-01.xlsx')).status()).toBe(404);
  expect(sent).toEqual([]);
  await ctx.close();
});

test('a visitor sees whether an all-in salary is enough for the year', async ({ browser, baseURL }) => {
  const ctx = await browser.newContext({ baseURL, viewport: { width: 360, height: 780 }, locale: 'de-AT' });
  const page = await ctx.newPage();
  await page.goto('/');
  await page.getByRole('link', { name: 'All-in-Rechner' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Deckt das All-in-Gehalt die Überstunden?');
  await page.waitForLoadState('networkidle');
  const result = page.getByRole('status');
  // 190 hours at 32 € against 12 x 450 €
  await expect(result).toContainText('Am Jahresende fehlen 680,00 € brutto.');
  await expect(result).toContainText('Das Gehalt reicht bis in den November.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/allin-rechner-handy.png`, fullPage: true });
  await page.getByLabel('Gehalt mit All-in, brutto im Monat (€)').fill('3.800');
  await expect(result).toContainText('Das Gehalt reicht. Es bleiben 1.120,00 €.');
  await expect(result).toContainText('noch 35 Überstunden');
  await page.getByLabel('Stunden mit 100 % Zuschlag im ganzen Jahr').fill('30');
  await expect(result).toContainText('fehlen 160,00 €');
  await page.getByLabel('Davon Grundgehalt (€)').fill('3.900');
  await expect(page.getByText('Höher als das ganze Gehalt?')).toBeVisible();
  await expect(result).toContainText('siehst du hier das Ergebnis');
  await page.getByLabel('Davon Grundgehalt (€)').fill('3.200');
  await page.getByLabel('März').fill('x');
  await expect(result).toContainText('Bitte bei März die Stunden angeben');
  // nothing is a number as well
  await page.getByLabel('März').fill('0');
  await expect(result).toContainText('Das Gehalt reicht');
  await page.addStyleTag({ content: '* { letter-spacing: 0.06em !important; }' }); // the fonts of phones are wider
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.getByRole('button', { name: 'Alle Monate leeren' }).click();
  await page.getByLabel('Stunden mit 100 % Zuschlag im ganzen Jahr').fill('');
  await expect(result).toContainText('Es bleiben 7.200,00 €');
  if (process.env.SHOT) {
    await page.setViewportSize({ width: 1280, height: 900 });
    await page.reload();
    await page.waitForLoadState('networkidle');
    await page.screenshot({ path: `${process.env.SHOT}/allin-rechner-pc.png`, fullPage: true });
  }
  await ctx.close();
});

/** A company of its own, so that its settings are nobody else's. */
async function registerCompany(page: Page, company: string, owner: string, email: string) {
  await page.goto('/registrieren');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Firma', { exact: true }).fill(company);
  await page.getByLabel('Dein Name').fill(owner);
  await page.getByLabel('Deine E-Mail-Adresse').fill(email);
  await page.getByLabel(/Ich registriere mich für ein Unternehmen/).check();
  await page.getByRole('button', { name: 'Weiter' }).click();
  await page.getByLabel('6-stelliger Code').fill((await page.getByTestId('demo-code').textContent())!.match(/\d{6}/)![0]);
  await page.getByRole('button', { name: 'Firma anlegen' }).click();
  await page.waitForURL('**/admin');
}

test('a workshop: whoever works on a new job enters it, on the phone and at the tablet', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const headers = { 'x-forwarded-for': `10.91.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: headers, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  await registerCompany(page, `Kfz ${tag} GmbH`, 'Sabine Huber', `sabine@${tag}.at`);

  await page.goto('/admin/projekte');
  await page.waitForLoadState('networkidle');
  const rule = page.getByTestId('staff-projects');
  await rule.getByLabel(/Alle dürfen beim Buchen selbst/).check();
  await rule.getByLabel('Üblicher Satz pro Stunde, netto (€)').fill('98,50');
  await rule.getByRole('button', { name: 'Übernehmen' }).click();
  await expect(rule.getByRole('status')).toHaveText('Gespeichert.');

  // on the phone, while the clock is running
  const employment = { weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-01-01' };
  const person = async (name: string, email: string | null) => {
    const made = await office.request.post('/api/admin/users', { data: { email, name, role: 'employee', personnelNo: null, managerId: null, employment } });
    expect(made.status(), await made.text()).toBe(201);
    return (await made.json()).user.id as string;
  };
  await person(`Emre ${tag}`, `emre@${tag}.at`);
  const pocket = await browser.newContext({ baseURL, extraHTTPHeaders: headers, viewport: { width: 360, height: 740 } });
  const phone = await pocket.newPage();
  await phone.goto('/login');
  await signIn(phone, `emre@${tag}.at`);
  await phone.goto('/app');
  await phone.waitForLoadState('networkidle');
  await phone.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(phone.getByRole('button', { name: 'Stopp' })).toBeVisible();
  const choice = phone.getByLabel('Projekt / Kostenstelle');
  await choice.selectOption({ label: '+ Neuer Auftrag' });
  const form = phone.getByTestId('new-project');
  await form.getByLabel('Name, Nummer oder Kennzeichen').fill('W-12345A');
  await form.getByLabel('Auftraggeber (optional)').fill('Familie Berger');
  if (process.env.SHOT) await phone.screenshot({ path: `${process.env.SHOT}/auftrag-handy.png`, fullPage: true });
  const saved = phone.waitForResponse((r) => r.url().endsWith('/api/timer') && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Auftrag anlegen' }).click();
  await expect(choice.locator('option:checked')).toHaveText('W-12345A');
  expect((await saved).ok()).toBe(true); // right after the start nobody is asked from when on
  await expect(phone.getByTestId('timer-change')).toHaveCount(0);
  await phone.reload();
  await expect(choice.locator('option:checked')).toHaveText('W-12345A');
  expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await pocket.close();

  // at the tablet, for somebody without an e-mail address
  const name = `Franz ${tag}`;
  const { pins } = await (await office.request.post('/api/pins', { data: { userIds: [await person(name, null)] } })).json();
  const { code } = await (await office.request.post('/api/admin/tablets', { data: { name: 'Werkstatt' } })).json();
  const wall = await browser.newContext({ baseURL, extraHTTPHeaders: headers, viewport: { width: 1024, height: 768 } });
  const tablet = await wall.newPage();
  await tablet.goto('/stempeluhr');
  await tablet.waitForLoadState('networkidle');
  await tablet.getByLabel('Code').fill(code);
  await tablet.getByRole('button', { name: 'Verbinden' }).click();
  const enter = async () => {
    await tablet.getByRole('button', { name, exact: true }).click();
    for (const d of pins[0].pin) await tablet.getByRole('button', { name: d, exact: true }).click();
  };
  await enter();
  await tablet.getByRole('button', { name: 'Auftrag wählen' }).click();
  await tablet.getByTestId('tablet-jobs').getByRole('button', { name: 'W-12345A', exact: true }).click();
  await expect(tablet.getByRole('button', { name: 'W-12345A' })).toBeVisible();
  await tablet.getByRole('button', { name: 'Einstempeln' }).click();
  await expect(tablet.getByTestId('tablet-done')).toContainText('Eingestempelt');
  await tablet.getByTestId('tablet-done').click();
  await enter();
  await expect(tablet.getByTestId('tablet-switch')).toContainText('W-12345A');
  if (process.env.SHOT) await tablet.screenshot({ path: `${process.env.SHOT}/auftrag-tablet.png` });
  await tablet.getByTestId('tablet-switch').click();
  const jobs = tablet.getByTestId('tablet-jobs');
  await jobs.getByLabel('Name, Nummer oder Kennzeichen').fill('GU 77 XY');
  if (process.env.SHOT) await tablet.screenshot({ path: `${process.env.SHOT}/auftrag-tablet-neu.png` });
  await jobs.getByRole('button', { name: '„GU 77 XY“ neu anlegen' }).click();
  await expect(tablet.getByTestId('tablet-done')).toContainText('Auftrag gewechselt');
  await expect(tablet.getByTestId('tablet-done')).toContainText('GU 77 XY');
  await wall.close();

  // the office sees both, with the usual rate; nothing of today is closed
  await page.goto('/admin/projekte');
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'GU 77 XY bearbeiten' }).click();
  await expect(page.getByLabel('Stundensatz netto (€)')).toHaveValue('98,50');
  await page.getByRole('button', { name: 'Abbrechen' }).click();
  await rule.getByRole('button', { name: 'Ansehen' }).click();
  await expect(rule.getByRole('status')).toHaveText('Da ist nichts aufzuräumen.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/auftrag-buero.png`, fullPage: true });
  // what is done is out of the way, and found again
  await page.getByRole('button', { name: 'GU 77 XY bearbeiten' }).click();
  await page.getByRole('checkbox', { name: 'aktiv', exact: true }).uncheck();
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('button', { name: 'GU 77 XY bearbeiten' })).toHaveCount(0);
  await page.getByRole('button', { name: '1 abgeschlossenes Projekt zeigen' }).click();
  await expect(page.getByRole('button', { name: 'GU 77 XY bearbeiten' })).toBeVisible();
  await office.close();
});

test('an installer: the customer signs on the phone, also in the cellar, and the office bills it', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const tag = `inst${Date.now()}`;
  const headers = { 'x-forwarded-for': `10.92.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: headers });
  const page = await office.newPage();
  await registerCompany(page, `Wagner ${tag} GmbH`, 'Petra Wagner', `petra@${tag}.at`);
  const person = await office.request.post('/api/admin/users', { data: { email: `dejan@${tag}.at`, name: 'Dejan Kovač', role: 'employee', personnelNo: null, managerId: null, employment: { weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-01-01' } } });
  expect(person.status(), await person.text()).toBe(201);
  expect((await office.request.post('/api/admin/projects', { data: { code: 'S-12', name: 'Bad Steiner', customer: 'Familie Steiner' } })).ok()).toBe(true);
  await page.goto('/admin/projekte');
  await page.waitForLoadState('networkidle');
  await page.getByTestId('slip-rule').getByRole('checkbox').check();
  await expect(page.getByTestId('slip-rule').getByRole('link', { name: 'Arbeitsscheine ansehen' })).toBeVisible();

  const pocket = await browser.newContext({ baseURL, extraHTTPHeaders: headers, viewport: { width: 360, height: 740 } });
  const phone = await pocket.newPage();
  await phone.goto('/login');
  await signIn(phone, `dejan@${tag}.at`);
  await phone.goto('/app');
  await phone.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  const kept = () => phone.evaluate(async () => !!(await caches.match('/app/arbeitsscheine')));
  await expect.poll(kept).toBe(true); // before the page was ever opened

  const shot = async (name: string) => process.env.SHOT && (await phone.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true }));
  const sign = async () => {
    const box = (await phone.getByTestId('signature').boundingBox())!;
    await phone.mouse.move(box.x + 40, box.y + 70);
    await phone.mouse.down();
    for (let i = 1; i <= 30; i++) await phone.mouse.move(box.x + 40 + i * 7, box.y + 50 + 30 * Math.sin(i / 2));
    await phone.mouse.up();
  };
  const fits = async () => expect(await phone.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);

  // booked yesterday and a fortnight ago, and no slip for either
  const ago = (n: number) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Vienna', dateStyle: 'short' }).format(new Date(Date.now() - n * 86_400_000));
  const { project } = await (await office.request.post('/api/projects', { data: { name: 'Therme Huber', customer: 'Anna Huber' } })).json();
  const { user: dejan } = await person.json();
  for (const [date, end] of [[ago(1), '10:15'], [ago(14), '09:00']]) expect((await office.request.post('/api/entries', { data: { userId: dejan.id, date, start: '08:00', end, breakMinutes: 0, type: 'work', location: 'field', projectId: project.id, note: 'Therme gewartet' } })).ok()).toBe(true);
  await phone.getByRole('link', { name: 'Arbeitsscheine' }).click();
  await phone.waitForURL('**/app/arbeitsscheine');
  await phone.waitForLoadState('networkidle');
  const missing = phone.getByTestId('slips-missing');
  await expect(missing.getByRole('listitem')).toHaveCount(1);
  await shot('schein-fehlt');
  await missing.getByRole('button', { name: /Therme Huber.*2:15 h/ }).click();
  await expect(phone.getByLabel('Kunde', { exact: true })).toHaveValue('Anna Huber');
  await expect(phone.getByLabel('Was wurde gemacht?')).toHaveValue('Therme gewartet');
  await expect(phone.getByLabel('Arbeit', { exact: true })).toHaveValue('2:15');
  await phone.getByLabel('Datum').fill(ago(14));
  await expect(phone.getByLabel('Arbeit', { exact: true })).toHaveValue('1:00');
  await phone.getByRole('button', { name: 'Abbrechen' }).click();
  await phone.getByRole('button', { name: 'Neuer Arbeitsschein' }).click();
  await phone.getByRole('button', { name: 'Weiter zur Unterschrift' }).click();
  await expect(phone.getByRole('alert').filter({ hasText: 'für wen du gearbeitet hast' })).toBeVisible();
  await phone.getByLabel('Projekt', { exact: true }).selectOption({ label: 'S-12 – Bad Steiner' });
  await expect(phone.getByLabel('Kunde', { exact: true })).toHaveValue('Familie Steiner');
  await phone.getByLabel('Was wurde gemacht?').fill('Waschtisch montiert');
  await phone.getByLabel('Material, eine Zeile je Posten').fill('1 Siphon\n2 Eckventile');
  await phone.getByLabel('Arbeit', { exact: true }).fill('3:30');
  await phone.getByLabel('Fahrzeit', { exact: true }).fill('0:30');
  await phone.getByRole('button', { name: 'Weitere Person' }).click();
  await phone.getByRole('group', { name: 'Weitere Person' }).getByLabel('Name').fill('Lehrling Jonas');
  await phone.getByRole('group', { name: 'Weitere Person' }).getByLabel('Stunden').fill('3:30');
  await fits();
  await shot('schein-form');
  // the phone loads the page anew after a call
  await phone.reload();
  await expect(phone.getByLabel('Was wurde gemacht?')).toHaveValue('Waschtisch montiert');
  await phone.getByRole('button', { name: 'Weiter zur Unterschrift' }).click();
  const paper = phone.getByTestId('slip-sign');
  await expect(paper).toContainText('7:30 h');
  await paper.getByRole('button', { name: 'Unterschreiben', exact: true }).click();
  await expect(paper.getByRole('alert')).toContainText('im Feld unterschreiben');
  await paper.getByLabel('Name in Blockschrift').fill('EVA STEINER');
  await sign();
  await fits();
  await shot('schein-unterschrift');
  await paper.getByRole('button', { name: 'Unterschreiben', exact: true }).click();
  await expect(phone.getByRole('status')).toContainText('Arbeitsschein Nr. 1 gespeichert.');
  await expect(phone.getByTestId('slips')).toContainText('Familie Steiner');
  await shot('schein-fertig');

  // the cellar: the page opens from the phone, and the signature waits there
  await expect(phone.getByLabel('Was wurde gemacht?')).toHaveCount(0);
  await setOffline(pocket, true);
  await phone.reload();
  await phone.getByRole('button', { name: 'Neuer Arbeitsschein' }).click();
  await phone.getByLabel('Kunde', { exact: true }).fill('Hausverwaltung Moser');
  await phone.getByLabel('Was wurde gemacht?').fill('Heizung entlüftet');
  await phone.getByRole('button', { name: 'Weiter zur Unterschrift' }).click();
  await paper.getByLabel('Name in Blockschrift').fill('K. MOSER');
  await sign();
  await paper.getByRole('button', { name: 'Unterschreiben', exact: true }).click();
  await expect(phone.getByText('wird gesendet, sobald du wieder Netz hast')).toBeVisible();
  await expect(phone.getByTestId('slips-waiting')).toContainText('Ein Arbeitsschein wartet');
  await shot('schein-keller');
  await setOffline(pocket, false);
  await expect(phone.getByTestId('slips-waiting')).toHaveCount(0);
  await expect(phone.getByTestId('slips')).toContainText('Hausverwaltung Moser');
  await expect(phone.getByText('sobald du wieder Netz hast')).toHaveCount(0);
  await pocket.close();

  // the office: both on paper, and ticked off once they are on the invoice
  await page.goto('/admin/projekte');
  await page.getByRole('link', { name: '2 Arbeitsscheine sind noch nicht verrechnet' }).click();
  const list = page.getByTestId('office-slips');
  await expect(list).toContainText('Nr. 2');
  await expect(list).toContainText('in den Zeiten steht dazu nichts'); // four hours signed, none recorded
  await page.waitForLoadState('networkidle');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/schein-buero.png`, fullPage: true });
  const pdf = await office.request.get('/api/export/slips?offen=1');
  expect([pdf.status(), pdf.headers()['content-type']]).toEqual([200, 'application/pdf']);
  if (process.env.SHOT) writeFileSync(`${process.env.SHOT}/scheine.pdf`, await pdf.body());
  // the list fits a phone as well
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.setViewportSize(size);
  await page.getByLabel('Alle 2 auswählen').check();
  await page.getByRole('button', { name: '2 als verrechnet markieren' }).click();
  await expect(page.getByText('Alle Arbeitsscheine sind verrechnet.')).toBeVisible();
  await page.getByRole('link', { name: 'Alle', exact: true }).click();
  await expect(list.getByText('verrechnet am')).toHaveCount(2);
  await office.close();
});

test('a building company: a shower for the whole crew, paid on its own and listed for the BUAK', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.93.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  const shot = async (name: string) => {
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true });
  };
  await registerCompany(page, `Bau ${tag} GmbH`, 'Petra Polier', `petra@${tag}.at`);
  // the trade brings it along
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  await page.getByText('Branche wählen').click();
  await page.getByRole('button', { name: 'Bau', exact: true }).click();
  await expect(page.getByText('einmal für die ganze Partie')).toBeVisible();
  await page.getByText('einmal für die ganze Partie').locator('xpath=ancestor::form').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText('Bau. 2 Zulagen werden mitgezählt.')).toBeVisible();

  // the crew as it stands in the office's list
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill('Name\tWochenstunden\tArbeitstage\nKurt Kurz\t39\tkurze/lange Woche\nLena Lang\t39\tjeden 2. Freitag frei');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByRole('cell', { name: 'abwechselnd Mo–Do 9:00, Fr 6:00 und Mo–Do 9:00', exact: true }).first()).toBeVisible();
  await expect(page.getByTestId('staff-longer')).toHaveCount(0); // 39 hours are the normal week
  await shot('bau-liste');
  await page.getByRole('button', { name: /anlegen$/ }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'die lange oder die kurze' })).toBeVisible();
  await page.getByLabel('Die kurze, der Freitag ist frei').check();
  await page.getByRole('button', { name: /anlegen$/ }).click();
  await expect(page.getByTestId('staff-summary')).toContainText('2 Personen angelegt');
  // two who have been there for longer
  const employment = { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-01-01' };
  for (const name of ['Anton Maurer', 'Bence Maurer']) expect((await office.request.post('/api/admin/users', { data: { email: null, name, role: 'employee', personnelNo: null, managerId: null, employment } })).status()).toBe(201);
  expect((await office.request.post('/api/admin/projects', { data: { code: 'B-7', name: 'Wohnbau Nord' } })).ok()).toBe(true);

  await page.goto('/admin');
  await page.getByRole('link', { name: 'Schlechtwetter', exact: true }).click();

  // the last ordinary working day
  let day = addDays(toISODate(new Date(), 'Europe/Vienna'), -1);
  while (isoWeekday(day) > 5 || holidayMap([Number(day.slice(0, 4))]).has(day)) day = addDays(day, -1);
  await page.getByLabel('Datum').fill(day);
  await page.waitForURL(`**/admin/schlechtwetter?d=${day}`);
  await page.waitForLoadState('networkidle');
  const crew = page.getByTestId('weather-people');
  await expect(crew.getByLabel(/Anton Maurer/)).toBeEnabled();
  await page.getByLabel('Wetter', { exact: true }).selectOption('frost');
  await page.getByLabel('Baustelle').selectOption({ label: 'B-7 – Wohnbau Nord' });
  await page.getByLabel('Stunden', { exact: true }).fill('3,5');
  await expect(crew).toContainText('es fallen 3:30 h aus');
  await crew.getByLabel(/Anton Maurer/).check();
  await crew.getByLabel(/Bence Maurer/).check();
  await shot('wetter-eintragen');
  await page.getByRole('button', { name: 'Für 2 Personen eintragen' }).click();
  await expect(page.getByRole('status')).toContainText('Anton Maurer (3:30 h), Bence Maurer (3:30 h)');
  await expect(crew.getByText('3:30 h schon eingetragen')).toHaveCount(2);
  const list = page.getByTestId('weather-list');
  await expect(list.getByText('noch 316:30 h von 320 h')).toHaveCount(2);
  await list.getByText('Anton Maurer').click();
  await expect(list).toContainText('3:30 h, Frost oder Eis, B-7 – Wohnbau Nord');
  await shot('wetter-liste');
  const file = await office.request.get(`/api/export/bad-weather?m=${day.slice(0, 7)}`);
  expect([file.status(), file.headers()['content-disposition']]).toEqual([200, expect.stringContaining('Schlechtwetter_')]);

  // entered for somebody who was not there
  page.on('dialog', (d) => d.accept());
  await list.getByRole('button', { name: 'Entfernen' }).first().click();
  await expect(list.getByText('Anton Maurer')).toHaveCount(0);
  await page.goto(`/admin/export?m=${day.slice(0, 7)}`);
  await expect(page.getByText('In diesem Monat sind 3:30 h wegen Schlechtwetter ausgefallen.')).toBeVisible();
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto(`/admin/schlechtwetter?d=${day}`);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await shot('wetter-handy');
  await office.close();
});

test('a security company: the list brings duties, readiness and the papers of the guards', async ({ browser, baseURL }) => {
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.94.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  await registerCompany(page, `Wache ${tag} GmbH`, 'Robert Adler', `robert@${tag}.at`);
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill('Name\tWochenstunden\tDienste\tAusweis gültig bis\tHundeführerschein\tFunktion\nDragan Kovac\t48\t12-Std-Dienste\t31.12.2031\tja\tWachorgan\nEva Ordner\tfallweise\tnach Bedarf\t30.06.2031\tnein\tKassa');
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-papers')).toContainText('Ausweis');
  await expect(page.getByTestId('staff-unused')).toHaveCount(0);
  await expect(page.getByRole('cell', { name: 'Ausweis bis 31.12.2031 · Hundeführerschein' })).toBeVisible();
  // one of them is not wanted
  await page.getByTestId('staff-papers').getByLabel('Hundeführerschein').uncheck();
  await expect(page.getByRole('cell', { name: 'Ausweis bis 31.12.2031 · Hundeführerschein' })).toHaveCount(0);
  // what people work as is offered, for a roster that asks for somebody of them
  await page.getByTestId('staff-papers').getByLabel('Funktion: Wachorgan, Kassa').check();
  await expect(page.getByRole('cell', { name: 'Ausweis bis 31.12.2031 · Wachorgan' })).toBeVisible();
  await expect(page.getByTestId('staff-longer')).toContainText('Dragan Kovac hat mehr als');
  await page.getByTestId('staff-readiness').getByRole('checkbox').check();
  await expect(page.getByTestId('staff-longer')).toHaveCount(0);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/wache-liste.png`, fullPage: true });
  await page.getByRole('button', { name: /anlegen$/ }).click();
  await expect(page.getByTestId('staff-summary')).toContainText('2 Personen angelegt');
  await page.goto('/admin/qualifikationen');
  const list = page.getByTestId('qualifications');
  await expect(list).toContainText('Ausweis');
  await expect(list).toContainText('Dragan Kovac');
  await expect(list).not.toContainText('Hundeführerschein');
  await office.close();
});

test('the roster says where fewer people are planned than a place needs, and a tap fills it', async ({ browser, baseURL }) => {
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.95.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  const shot = async (name: string) => {
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true });
  };
  await registerCompany(page, `Objekt ${tag} GmbH`, 'Robert Adler', `robert@${tag}.at`);
  expect((await office.request.post('/api/admin/projects', { data: { code: 'WS', name: 'Werk Süd' } })).ok()).toBe(true);
  expect((await office.request.post('/api/admin/qualifications', { data: { name: 'Erste Hilfe' } })).ok()).toBe(true);
  // next week, all of it still to come
  await page.goto('/admin/dienstplan');
  await page.waitForLoadState('networkidle');
  await expect(page.getByTestId('staffing-gaps')).toHaveCount(0);
  await page.getByRole('button', { name: 'Mindestbesetzung' }).click();
  await page.getByLabel('Wo?').selectOption({ label: 'Werk Süd' });
  await page.getByRole('button', { name: 'Sa', exact: true }).click();
  await page.getByRole('button', { name: 'So', exact: true }).click();
  await page.getByLabel('Auch an Feiertagen').check();
  await page.getByLabel('Von', { exact: true }).fill('18:00');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Beginn und Ende sind gleich' })).toBeVisible();
  await page.getByLabel('Bis', { exact: true }).fill('06:00');
  await page.getByLabel('Personen').fill('0');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'von 1 bis 50' })).toBeVisible();
  await page.getByLabel('Personen').fill('2');
  await shot('besetzung-fenster');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByTestId('staffing-rules')).toContainText('täglich 18:00–06:00, 2 Personen');
  await page.getByRole('button', { name: 'Schließen' }).click();
  const gaps = page.getByTestId('staffing-gaps').getByRole('button', { name: /Werk Süd/ });
  await expect(gaps).toHaveCount(7);
  await expect(gaps.first()).toContainText('Werk Süd · 2 Personen');
  await shot('besetzung-plan');
  // it does not have to be found in the plan
  const plan = page.url();
  await page.getByRole('link', { name: 'Nach Projekt' }).click();
  await expect(page.getByTestId('project-gaps')).toContainText('An 7 Stellen ist die Mindestbesetzung noch nicht geplant.');
  await expect(page.getByTestId('project-short').first()).toContainText('2 Personen fehlen');
  await shot('besetzung-projekt');
  await page.goto('/admin');
  await expect(page.getByTestId('understaffed')).toContainText('Werk Süd');
  await shot('besetzung-start');
  await page.goto(plan);
  await page.waitForLoadState('networkidle');
  // one tap writes it out as an open shift with everything filled in
  await gaps.first().click();
  await expect(page.getByLabel('Ende', { exact: true })).toHaveValue('06:00');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(gaps).toHaveCount(6);
  await expect(page.getByTestId('open-shifts')).toContainText('Werk Süd');
  // a phone shows one day; the others say how many are missing
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('group', { name: 'Tag', exact: true }).getByRole('button', { name: /^Di/ }).click();
  await expect(page.getByRole('button', { name: /^Mi .*2 zu wenig/ })).toBeVisible();
  await shot('besetzung-handy');
  await page.getByRole('button', { name: 'Alle als offene Schichten eintragen' }).click();
  await expect(page.getByText('12 offene Schichten eingetragen')).toBeVisible();
  await expect(page.getByTestId('staffing-gaps')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^So .*2 offen$/ })).toBeVisible();
  await page.getByRole('button', { name: 'Weitere', exact: true }).click();
  await page.getByRole('button', { name: 'Mindestbesetzung' }).click();
  // one of the two has to know first aid; nobody planned does
  await page.getByRole('button', { name: 'Weitere Angabe' }).click();
  await page.getByLabel('Wo?').selectOption({ label: 'Werk Süd' });
  await page.getByRole('checkbox', { name: 'Rund um die Uhr' }).check();
  await expect(page.getByLabel('Wechsel um')).toHaveValue('06:00');
  await expect(page.getByLabel('Bis', { exact: true })).toHaveCount(0);
  await page.getByRole('checkbox', { name: 'Rund um die Uhr' }).uncheck();
  await page.getByLabel('Von', { exact: true }).fill('18:00');
  await page.getByLabel('Bis', { exact: true }).fill('06:00');
  await page.getByLabel('Mit Qualifikation').selectOption({ label: 'Erste Hilfe' });
  await shot('besetzung-quali');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByTestId('staffing-rules')).toContainText('1 Person mit „Erste Hilfe“');
  await page.getByRole('button', { name: 'Schließen' }).click();
  await page.setViewportSize({ width: 1280, height: 900 });
  await expect(gaps.first()).toContainText('1 Person mit „Erste Hilfe“');
  await shot('besetzung-quali-plan');
  await gaps.first().click();
  // two are written out already: one of them asks for it now, instead of a third
  await expect(page.getByRole('button', { name: 'Erste Hilfe', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Speichern' }).click();
  await expect(gaps).toHaveCount(3);
  await page.getByRole('button', { name: 'Alle als offene Schichten eintragen' }).click();
  await expect(page.getByText('3 offene Schichten verlangen jetzt die Qualifikation.')).toBeVisible();
  await expect(page.getByTestId('staffing-gaps')).toHaveCount(0);
  await expect(page.getByTestId('open-shifts').getByRole('button', { name: /18:00/ })).toHaveCount(14);
  await shot('besetzung-quali-fertig');
  await page.getByRole('button', { name: 'Mindestbesetzung' }).click();
  page.on('dialog', (d) => d.accept());
  await page.getByRole('button', { name: /^Löschen: Werk Süd/ }).first().click();
  await expect(page.getByTestId('staffing-rules').getByRole('listitem')).toHaveCount(1);
  await page.getByRole('button', { name: /^Löschen: Werk Süd/ }).click();
  await expect(page.getByTestId('staffing-rules')).toHaveCount(0);
  await office.close();
});

test('the open shifts of a week find their people by themselves, and it can be taken back', async ({ browser, baseURL }) => {
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.95.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  const shot = async (name: string) => {
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true });
  };
  await registerCompany(page, `Tor ${tag} GmbH`, 'Robert Adler', `robert@${tag}.at`);
  const post = async (url: string, data: object) => {
    const r = await office.request.post(url, { data });
    expect(r.ok(), await r.text()).toBe(true);
  };
  for (const name of ['Anna Wach', 'Bert Wach', 'Cem Wach']) await post('/api/admin/users', { name, email: null, role: 'employee', personnelNo: null, managerId: null, employment: { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false } });
  // the first full week of next February: no holiday whatever the year
  const day = (i: number) => {
    const d = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 1, 1));
    d.setUTCDate(1 + ((8 - d.getUTCDay()) % 7) + i);
    return d.toISOString().slice(0, 10);
  };
  await post('/api/admin/shifts', { action: 'open', shift: { date: day(0), also: [day(1), day(2), day(3)], start: '08:00', end: '16:30', breakMinutes: 30, location: 'office', count: 1 } });
  await page.goto(`/admin/dienstplan?w=${day(0)}`);
  await page.waitForLoadState('networkidle');
  const open = page.getByTestId('open-shifts');
  const waiting = open.getByRole('button', { name: /08:00/ });
  await expect(waiting).toHaveCount(4);
  await open.getByRole('button', { name: 'Automatisch besetzen' }).click();
  const people = page.getByTestId('fill-people');
  await expect(people.getByLabel(/Anna Wach/)).toBeChecked();
  await expect(people.getByLabel(/Robert Adler/)).toHaveCount(0);
  await people.getByLabel(/Cem Wach/).uncheck();
  await shot('besetzen-fenster');
  await page.getByRole('button', { name: '4 Schichten besetzen' }).click();
  await expect(page.getByText(/4 Schichten eingeteilt, als Entwurf/)).toBeVisible();
  await expect(waiting).toHaveCount(0);
  const row = (name: string) => page.getByRole('row').filter({ hasText: name }).getByRole('button', { name: /08:00/ });
  await expect(row('Anna Wach')).toHaveCount(2);
  await expect(row('Bert Wach')).toHaveCount(2);
  await expect(row('Cem Wach')).toHaveCount(0);
  await shot('besetzen-fertig');
  await page.getByRole('button', { name: 'Rückgängig' }).click();
  await expect(page.getByText('Zurückgenommen, die Schichten sind wieder offen.')).toBeVisible();
  await expect(waiting).toHaveCount(4);
  // with one person only, what is left over stays open and says why
  await page.setViewportSize({ width: 390, height: 844 });
  await open.getByRole('button', { name: 'Automatisch besetzen' }).click();
  for (const name of ['Bert Wach', 'Cem Wach']) await people.getByLabel(new RegExp(name)).uncheck();
  await shot('besetzen-handy');
  await page.getByRole('button', { name: '4 Schichten besetzen' }).click();
  await expect(page.getByText(/2 Schichten eingeteilt, als Entwurf.* 2 bleiben offen: keine Vertragsstunden mehr frei\./)).toBeVisible();
  await office.close();
});

test('a caterer: many who come when needed stay out of the way, and one question is enough for three waiters', async ({ browser, baseURL }) => {
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.96.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  const shot = async (name: string) => {
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true });
  };
  await registerCompany(page, `Tafel ${tag} GmbH`, 'Nora Fest', `nora@${tag}.at`);
  const post = async (url: string, data: object) => {
    const r = await office.request.post(url, { data });
    expect(r.ok(), await r.text()).toBe(true);
  };
  const called = ['Anna', 'Bert', 'Cem', 'Dora', 'Emil', 'Fina', 'Gerd'];
  for (const name of called)
    await post('/api/admin/users', { name: `${name} Hilfe`, email: `${name.toLowerCase()}@${tag}.at`, role: 'employee', personnelNo: null, managerId: null, employment: { weeklyMinutes: 0, targetMode: 'plan', casual: true, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false } });
  const d = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 1, 1));
  d.setUTCDate(1 + ((8 - d.getUTCDay()) % 7));
  const monday = d.toISOString().slice(0, 10);
  await post('/api/admin/shifts', { action: 'open', shift: { date: monday, start: '15:00', end: '22:00', breakMinutes: 30, location: 'field', count: 3 } });
  await page.goto(`/admin/dienstplan?w=${monday}`);
  await page.waitForLoadState('networkidle');
  const idle = page.getByTestId('idle-people');
  const cells = page.getByRole('button', { name: /^Schicht hinzufügen: .* Hilfe, / });
  await expect(idle).toContainText('7 weitere kommen nach Bedarf');
  await expect(idle).toContainText('Anna Hilfe, Bert Hilfe');
  await expect(cells).toHaveCount(0);
  await shot('catering-plan');
  await idle.getByRole('button').click();
  await expect(cells).toHaveCount(49);
  await idle.getByRole('button').click();

  await page.getByTestId('open-shifts').getByRole('button', { name: /15:00–22:00/ }).first().click();
  await page.getByRole('button', { name: 'Jemanden finden' }).click();
  const find = page.getByRole('dialog', { name: 'Wer übernimmt die Schicht?' });
  await expect(find.getByTestId('same-shifts')).toHaveText('Diese Schicht ist noch 3-mal frei. Frag alle auf einmal: Wer zusagt, bekommt die nächste.');

  // with sixty people, one of whom has said no: nobody is asked again, and the rest in two steps
  const steps: number[] = [];
  await page.route('**/api/admin/shifts', async (r) => {
    const sent = r.request().postDataJSON();
    if (sent.action === 'ask') {
      steps.push(sent.userIds.length);
      return r.fulfill({ json: { asked: sent.userIds.map((_: string, i: number) => `Person ${i}`), left: [] } });
    }
    if (sent.action !== 'candidates') return r.continue();
    const answer = await r.fetch();
    const data = await answer.json();
    const many = Array.from({ length: 60 }, (_, i) => ({ ...data.candidates[0], userId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, name: `Person ${i}`, offer: i ? null : 'declined' }));
    return r.fulfill({ response: answer, json: { ...data, candidates: many } });
  });
  await find.getByRole('button', { name: 'Schließen' }).click();
  await page.getByTestId('open-shifts').getByRole('button', { name: /15:00–22:00/ }).first().click();
  await page.getByRole('button', { name: 'Jemanden finden' }).click();
  await find.getByRole('button', { name: 'Alle 59 auswählen' }).click();
  await find.getByRole('button', { name: '59 Personen fragen' }).click();
  await expect(find.getByRole('status')).toContainText('Gefragt: ');
  expect(steps).toEqual([50, 9]);
  // the list may still be loading
  await page.unrouteAll({ behavior: 'wait' });
  await find.getByRole('button', { name: 'Schließen' }).click();
  await page.getByTestId('open-shifts').getByRole('button', { name: /15:00–22:00/ }).first().click();
  await page.getByRole('button', { name: 'Jemanden finden' }).click();
  await find.getByRole('button', { name: 'Alle 7 auswählen' }).click();
  await find.getByRole('button', { name: '7 Personen fragen' }).click();
  await expect(find.getByText('gefragt', { exact: true })).toHaveCount(7);
  await expect(find.getByTestId('same-shifts')).toHaveText('Diese Schicht ist noch 3-mal frei.');
  page.on('dialog', (x) => x.accept());
  await find.getByRole('button', { name: 'Anna Hilfe einteilen' }).click();
  await expect(page.getByText('Anna Hilfe übernimmt die Schicht.')).toBeVisible();
  // the others can still agree to the two that are left
  await expect(page.getByTestId('open-shifts').getByRole('button', { name: /6 gefragt/ })).toHaveCount(2);
  await page.setViewportSize({ width: 360, height: 740 });
  await expect(idle).toContainText('6 weitere');
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  const cell = await page.getByTestId('open-shifts').getByRole('button', { name: /6 gefragt/ }).first().boundingBox();
  expect(cell!.width).toBeGreaterThan(90);
  await shot('catering-handy');
  await office.close();
});

test('a haulier: the day allowance of the drivers comes from their clock', async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const office = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.97.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await office.newPage();
  const shot = async (name: string) => {
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true });
  };
  await registerCompany(page, `Fracht ${tag} GmbH`, 'Frieda Fracht', `frieda@${tag}.at`);
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  await page.getByText('Branche wählen').click();
  await page.getByRole('button', { name: 'Transport', exact: true }).click();
  await page.getByLabel('Taggeld für einen ganzen Tag (€)').fill('viel');
  const save = page.getByLabel('Taggeld für einen ganzen Tag (€)').locator('xpath=ancestor::form').getByRole('button', { name: 'Speichern' });
  await save.click();
  await expect(page.getByText('Bitte den Betrag in Euro angeben, z. B. 28,50, oder das Feld leer lassen.')).toBeVisible();
  await page.getByLabel('Taggeld für einen ganzen Tag (€)').fill('27,60');
  await shot('transport-branche');
  await save.click();
  await expect(page.getByText('Transport. Eine Zulage wird mitgezählt.')).toBeVisible();

  const made = await office.request.post('/api/admin/users', { data: { name: 'Dora Diesel', email: null, role: 'employee', personnelNo: null, managerId: null, employment: { weeklyMinutes: 2400, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, startDate: '2026-01-01', trackingStart: '2026-01-01' } } });
  expect(made.ok(), await made.text()).toBe(true);
  const { id } = (await made.json()).user;
  for (const [date, start, end, endNextDay, location] of [['2026-04-07', '06:00', '14:30', false, 'field'], ['2026-04-08', '22:00', '03:00', true, 'field'], ['2026-04-10', '08:00', '16:00', false, 'remote']] as const) {
    const r = await office.request.post('/api/entries', { data: { userId: id, date, start, end, endNextDay, type: 'work', location } });
    expect(r.ok(), await r.text()).toBe(true);
  }
  await page.goto('/admin/export?m=2026-04');
  await page.waitForLoadState('networkidle');
  // nine hours on Tuesday, two on Wednesday and three on Thursday
  await page.getByRole('button', { name: 'Ansehen und übernehmen' }).click();
  const list = page.getByTestId('allowance-list');
  await expect(list).toContainText('Dora Diesel');
  await expect(list).toContainText('3 Tage');
  await expect(list).toContainText('32,20 €');
  await page.getByRole('dialog').getByRole('button', { name: 'Schließen' }).click();

  // the rule itself, and the same again as a template
  await page.getByRole('button', { name: 'Aus den Zeiten berechnen' }).click();
  const form = page.getByRole('dialog');
  await expect(form.getByTestId('allowance-rules')).toContainText('je Tag am Ort „Außendienst“ mit mehr als 3 h, je angefangene Stunde ein Zwölftel von 27,60 €');
  await form.getByRole('button', { name: 'Taggeld ändern' }).click();
  await expect(form.getByLabel('Was gemeldet wird')).toHaveValue('twelfths');
  await form.getByLabel('Euro für den ganzen Tag').fill('30');
  await expect(form.getByLabel('Bis höchstens (optional)')).toHaveCount(0);
  await form.getByRole('button', { name: 'Speichern' }).click();
  await expect(form.getByTestId('allowance-rules')).toContainText('ein Zwölftel von 30,00 €');
  await form.getByRole('button', { name: 'Weitere Zulage' }).click();
  await form.getByRole('button', { name: 'Transport' }).click();
  await expect(form.getByLabel('Ab wie vielen Stunden am Tag (optional)')).toHaveValue('3:01');
  await page.setViewportSize({ width: 360, height: 740 });
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
  await shot('transport-zulage');
  await office.close();
});

test('a factory: one week is planned, and the groups move on by a shift every week', async ({ browser, baseURL }) => {
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.98.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await registerCompany(page, `Metall ${tag} GmbH`, 'Petra Metall', `petra@${tag}.at`);
  const add = async (name: string, more: object = {}) => {
    const r = await ctx.request.post('/api/admin/users', { data: { name, email: null, role: 'employee', personnelNo: null, managerId: null, employment: { weeklyMinutes: 2310, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false, targetMode: 'plan', ...more } } });
    expect(r.status(), await r.text()).toBe(201);
    return (await r.json()).user.id as string;
  };
  // four weeks without a holiday on Monday or Tuesday
  const today = toISODate(new Date(), 'Europe/Vienna');
  const free = (d: string) => !holidayMap([Number(d.slice(0, 4))]).has(d);
  let monday = addDays(today, 15 - isoWeekday(today));
  while (![0, 1, 7, 8, 14, 15, 21, 22].every((n) => free(addDays(monday, n)))) monday = addDays(monday, 7);
  const on = (n: number) => addDays(monday, n);
  const people: Array<[string, string, string]> = [['Josef Brandl', '06:00', '14:00'], ['Leo Huber', '06:00', '14:00'], ['Emre Celik', '14:00', '22:00'], ['Karin Wolf', '22:00', '06:00'], ['Peter Fuchs', '07:00', '16:00'], ['Paula Teil', '06:00', '14:00']];
  const ids: Record<string, string> = {};
  for (const [name, start, end] of people) {
    const part = name === 'Paula Teil';
    const userId = ids[name] = await add(name, part ? { weeklyMinutes: 480 } : {});
    for (const n of part ? [0] : [0, 1]) expect((await ctx.request.post('/api/admin/shifts', { data: { action: 'upsert', shift: { userId, date: on(n), start, end, breakMinutes: 30, location: 'office' } } })).ok()).toBe(true);
  }
  await page.goto(`/admin/dienstplan?w=${monday}`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Weiter kopieren' }).click();
  const sheet = page.getByRole('dialog');
  await sheet.getByRole('checkbox', { name: /Schichten wechseln von Woche zu Woche/ }).check();
  // the day shift stays out of it
  await expect(sheet.getByRole('checkbox', { name: /06:00–14:00 Leo Huber, Josef Brandl|06:00–14:00 Josef Brandl, Leo Huber/ })).toBeChecked();
  await expect(sheet.getByRole('checkbox', { name: /07:00–16:00 Peter Fuchs/ })).not.toBeChecked();
  await sheet.getByRole('group', { name: 'Wer arbeitet nie nachts?' }).getByRole('checkbox', { name: 'Leo Huber' }).check();
  await sheet.getByLabel('In wie viele Wochen danach?').selectOption('3');
  const ways = sheet.getByTestId('ways').getByRole('listitem');
  await expect(ways.filter({ hasText: 'Josef Brandl' })).toHaveText(/Josef Brandl, Paula Teil: KW \d+ ab 14:00, KW \d+ ab 22:00, KW \d+ ab 06:00$/);
  await expect(ways.filter({ hasText: 'Leo Huber' })).toHaveText(/Leo Huber: KW \d+ ab 14:00, KW \d+ ab 06:00, KW \d+ ab 14:00$/);
  await expect(ways.filter({ hasText: 'Teilzeit' })).toHaveText('Paula Teil: nur an den Wochentagen dieser Woche, wegen der Teilzeit.');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/wechsel.png` });
  await sheet.getByRole('button', { name: 'Kopieren' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'mit Schichtwechsel in die nächsten 3 Wochen übernommen' })).toBeVisible();
  const starts: Record<string, string[]> = { 'Josef Brandl': ['14:00–22:00', '22:00–06:00', '06:00–14:00'], 'Leo Huber': ['14:00–22:00', '06:00–14:00', '14:00–22:00'], 'Peter Fuchs': ['07:00–16:00', '07:00–16:00', '07:00–16:00'] };
  for (const week of [0, 1, 2]) {
    await page.goto(`/admin/dienstplan?w=${on(7 * (week + 1))}`);
    await expect(page.getByRole('row', { name: /Paula Teil/ }).getByRole('button', { name: /\d\d:\d\d–\d\d:\d\d/ })).toHaveCount(1);
    for (const [name, times] of Object.entries(starts)) await expect(page.getByRole('row', { name: new RegExp(name) }).getByRole('button', { name: new RegExp(times[week]) })).not.toHaveCount(0);
  }

  // whoever works at night shows up where the free health checks are
  await page.goto('/admin/mitarbeiter');
  await expect(page.getByTestId('night-hint')).toHaveCount(0);
  const night = await ctx.request.post('/api/entries', { data: { userId: ids['Leo Huber'], date: addDays(toISODate(new Date(), 'Europe/Vienna'), -3), start: '22:00', end: '06:00', breakMinutes: 30, type: 'work', location: 'office' } });
  expect(night.ok(), await night.text()).toBe(true);
  await page.goto('/admin/mitarbeiter');
  await page.getByTestId('night-hint').getByRole('link', { name: 'Ansehen' }).click();
  await expect(page.getByRole('heading', { name: 'Nachtarbeit' })).toBeVisible();
  await expect(page.getByTestId('night-others').getByRole('listitem').filter({ hasText: 'Leo Huber' })).toContainText('1 Nacht');
  await ctx.close();
});

test('a petrol station: the list says what marginal staff may work, and who steps in at both sites', async ({ browser, baseURL }) => {
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const ctx = await browser.newContext({ baseURL, extraHTTPHeaders: { 'x-forwarded-for': `10.99.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  await registerCompany(page, `Tankstelle ${tag} KG`, 'Hannes Tank', `hannes@${tag}.at`);
  await page.waitForLoadState('networkidle');
  await page.getByText('Branche wählen').click();
  await page.getByRole('button', { name: 'Tankstelle', exact: true }).click();
  await expect(page.getByText('mit mehr als 80 m² Verkaufsfläche')).toBeVisible();
  await page.goto('/admin/mitarbeiter/import');
  await page.getByLabel('Mitarbeiterliste').fill(['Name\tStandort\tBeschäftigung\tStd/Wo\tEinsatz\tStundenlohn', 'Aylin Demir\tNord\tTeilzeit\t16\tnach Plan\t13,20', 'Tobias Lang\tNord\tgeringf.\t9\tWochenende\t13,20', 'Nina Bauer\tSüd\tTeilzeit\t\tMo-Fr\t13,20', 'Paul Moser\tbeide\tVollzeit\t38,5\tnach Plan\t14,10'].join('\n'));
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByTestId('staff-marginal')).toContainText('Tobias Lang 41:45 h');
  await expect(page.getByText('springt in allen Abteilungen ein')).toBeVisible();
  await expect(page.getByText('Wer in Teilzeit arbeitet, hat keine 38:30 h')).toBeVisible();
  await page.getByLabel('Wochenstunden in Zeile 3').fill('16');
  await page.getByLabel('Wochenstunden in Zeile 3').press('Enter');
  await page.getByRole('button', { name: '4 Personen anlegen' }).click();
  await expect(page.getByText('4 Personen angelegt')).toBeVisible();
  // a week without a holiday, two shifts a day at each site
  const today = toISODate(new Date(), 'Europe/Vienna');
  let monday = addDays(today, 15 - isoWeekday(today));
  while ([0, 1, 2].some((n) => holidayMap([Number(addDays(monday, n).slice(0, 4))]).has(addDays(monday, n)))) monday = addDays(monday, 7);
  await page.goto(`/admin/dienstplan?w=${monday}`);
  const sites = await page.locator('a[href*="abt="]').evaluateAll((all) => all.map((a) => [a.textContent, new URL((a as HTMLAnchorElement).href).searchParams.get('abt')]));
  expect(sites.map(([name]) => name)).toEqual(['Nord', 'Süd']);
  for (const [, departmentId] of sites) for (const n of [0, 1, 2]) expect((await ctx.request.post('/api/admin/shifts', { data: { action: 'open', shift: { date: addDays(monday, n), start: '06:00', end: '14:00', breakMinutes: 30, location: 'office', departmentId, needs: [] } } })).ok()).toBe(true);
  await page.reload();
  await page.getByRole('button', { name: 'Automatisch besetzen' }).click();
  await page.getByRole('dialog').getByRole('button', { name: '6 Schichten besetzen' }).click();
  await expect(page.getByRole('status').filter({ hasText: '6 Schichten eingeteilt' })).toBeVisible({ timeout: 20_000 });
  // a week later two are needed from seven to four, and from eight to two somebody who may sell tobacco: one shift each, not pieces of an hour
  const post = async (url: string, data: object) => {
    const r = await ctx.request.post(url, { data });
    expect(r.ok(), await r.text()).toBe(true);
    return r.json();
  };
  const [[, north]] = sites;
  const { qualification } = await post('/api/admin/qualifications', { name: 'Trafik' });
  const rule = { departmentId: north, days: [4], holidays: true, people: 1 };
  await post('/api/admin/staffing', { ...rule, start: '07:00', end: '16:00', people: 2 });
  await post('/api/admin/staffing', { ...rule, start: '08:00', end: '14:00', qualificationId: qualification.id });
  await page.goto(`/admin/dienstplan?w=${monday}&abt=${north}`);
  const gaps = page.getByTestId('staffing-gaps');
  await expect(gaps.getByRole('button', { name: /^07:00–16:00/ })).toHaveText([/1 Person$/, /1 Person, von 08:00 bis 14:00 mit „Trafik“/]);
  await expect(gaps.getByRole('button', { name: /^\d\d:/ })).toHaveCount(2);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/luecken.png`, fullPage: true });
  await gaps.getByRole('button', { name: 'Alle als offene Schichten eintragen' }).click();
  await expect(page.getByText('2 offene Schichten eingetragen.')).toBeVisible();
  await expect(gaps).toHaveCount(0);
  await ctx.close();
});

test('a vineyard: limits of its own, the harvest as a peak and a list of the pickers', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, locale: 'de-AT', timezoneId: 'Europe/Vienna', extraHTTPHeaders: { 'x-forwarded-for': `10.93.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  const shot = async (name: string) => {
    if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/${name}.png`, fullPage: true });
  };
  await registerCompany(page, `Weingut ${tag}`, 'Rosa Winzer', `rosa@${tag}.at`);
  await page.goto('/admin');
  await page.waitForLoadState('networkidle');
  await page.getByText('Branche wählen').click();
  await page.getByRole('button', { name: 'Landwirtschaft, Weinbau, Gärtnerei' }).click();
  const law = page.getByText(/höchstens 11 Stunden am Tag und 52 in der Woche/);
  await expect(law).toBeVisible();
  await shot('wein-branche');
  await law.locator('xpath=ancestor::form').getByRole('button', { name: 'Speichern' }).click();
  await expect(page.getByText(/^Landwirtschaft\. /)).toBeVisible();

  await page.goto('/admin/einstellungen#landwirtschaft');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('In Arbeitsspitzen 12 h, sonst höchstens 11 h (LAG 2021 § 160)')).toBeVisible();
  await page.getByRole('button', { name: 'Arbeitsspitze hinzufügen' }).click();
  await page.getByLabel('Arbeitsspitze 1 von').fill('1.9.');
  const save = page.locator('#regeln').getByRole('button', { name: /speichern/i }).last();
  await save.click();
  await expect(page.getByText(/Nicht gespeichert: Bitte bei den Arbeitsspitzen/)).toBeVisible();
  await page.getByLabel('Arbeitsspitze 1 bis').fill('31.10.');
  await save.click();
  await expect(page.getByText('Gespeichert.')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel('Arbeitsspitze 1 bis')).toHaveValue('31.10.');
  await shot('wein-regeln');

  // the list of the pickers says from when to when, and nobody stays when the harvest is over
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toLocaleDateString('de-AT', { timeZone: 'Europe/Vienna', day: '2-digit', month: '2-digit', year: 'numeric' });
  await page.goto('/admin/mitarbeiter/import');
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Mitarbeiterliste').fill(`Erntehelfer Lese\n\nName;von;bis;Std/Wo\nKovács Bence;${day(5)};${day(45)};40\nKovács Réka;${day(5)};${day(45)};40`);
  await page.getByRole('button', { name: 'Vorschau' }).click();
  await expect(page.getByLabel('Bei Befristeten gleich den Austritt eintragen')).toBeChecked();
  await shot('wein-liste');
  await page.getByRole('button', { name: '2 Personen anlegen' }).click();
  await expect(page.getByText('2 Personen angelegt')).toBeVisible();
  await context.close();
});

test('a pizzeria: contracts with fixed days beside a plan with others are put right with one click', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ baseURL, locale: 'de-AT', timezoneId: 'Europe/Vienna', extraHTTPHeaders: { 'x-forwarded-for': `10.90.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` }, viewport: { width: 1200, height: 900 } });
  const page = await context.newPage();
  const tag = Array.from({ length: 6 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join('');
  await registerCompany(page, `Pizzeria ${tag}`, 'Enzo Ricci', `enzo@${tag}.at`);
  const post = async (url: string, data: object) => {
    const res = await page.request.post(url, { data });
    expect(res.ok(), await res.text()).toBe(true);
    return res.json();
  };
  const person = { email: null, role: 'employee', personnelNo: null, managerId: null };
  const employment = { weeklyMinutes: 1200, workDays: [1, 2, 3, 4, 5], recordMode: 'full', gleitzeit: false, vacationDaysPerYear: 25, openingBalanceMinutes: 0, allIn: false };
  const { user } = await post('/api/admin/users', { ...person, name: 'Giulia Service', employment });
  const now = new Date();
  // three weeks ahead: no holiday matters, the days of the contract are not all filled
  const at = (n: number) => new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate() - ((now.getDay() + 6) % 7) + 21 + n)).toISOString().slice(0, 10);
  for (const n of [1, 5, 6]) await post('/api/admin/shifts', { action: 'upsert', shift: { userId: user.id, date: at(n), start: '17:00', end: '22:00', breakMinutes: 0, location: 'site:Betrieb' } });
  await page.goto(`/admin/dienstplan?w=${at(0)}`);
  await page.waitForLoadState('networkidle');
  const hint = page.getByTestId('fixed-days');
  await expect(hint).toContainText('Im Vertrag stehen feste Arbeitstage, im Plan andere: Giulia Service (Mo–Fr).');
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/feste-tage.png`, fullPage: true });
  await hint.getByRole('button', { name: 'Soll-Zeit aus dem Dienstplan nehmen' }).click();
  await expect(hint).toHaveCount(0);
  await expect(page.getByText('Vertrag 20:00 h · Soll aus Plan')).toBeVisible();
  await context.close();
});
