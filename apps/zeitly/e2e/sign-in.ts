import { expect, type Page } from '@playwright/test';

/** Asks for a code and signs in. Only the newest code counts, so when another test asks for the same person in between, once more. */
export async function signIn(page: Page, email: string): Promise<void> {
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Dienstliche E-Mail-Adresse').fill(email);
  await page.getByRole('button', { name: 'Code anfordern' }).click();
  const shown = page.getByTestId('demo-code');
  const inside = () => /^\/(app|admin)/.test(new URL(page.url()).pathname);
  for (let tries = 1; ; tries++) {
    const code = (await shown.textContent())!.match(/\d{6}/)![0];
    await page.getByLabel('6-stelliger Code').fill(code);
    const answer = page.waitForResponse((r) => r.url().endsWith('/api/auth/verify'));
    await page.getByRole('button', { name: 'Anmelden' }).click();
    if ((await answer).ok() || tries === 3) break;
    await page.getByRole('button', { name: 'Code erneut senden' }).click();
    await expect(shown).not.toContainText(code);
  }
  await expect.poll(inside, { timeout: 30_000 }).toBe(true);
}
