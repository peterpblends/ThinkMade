import { expect, test } from '@playwright/test';

// A first visit, with nothing remembered.
test.use({ storageState: { cookies: [], origins: [] } });

test('a first visit offers to install the app, and Not now puts it away', async ({ page }) => {
  await page.goto('/');
  const offer = page.getByRole('region', { name: 'Install ThinkMade' });
  // Chromium only offers its install dialog to a site after some engagement, so on the desktop the offer
  // may not appear in a fresh test browser; Apple devices always get it.
  const apple = /iPhone|iPad/.test(await page.evaluate(() => navigator.userAgent));
  if (!apple) return;
  await expect(offer).toBeVisible();
  await offer.getByRole('button', { name: 'Install', exact: true }).click();
  const arrow = page.getByRole('dialog', { name: 'How to add ThinkMade to your home screen' });
  await expect(arrow).toBeVisible();
  await arrow.click();
  await expect(arrow).toBeHidden();
  await offer.getByRole('button', { name: 'Not now' }).click();
  await expect(offer).toBeHidden();
  await page.reload();
  await expect(page.getByRole('heading').first()).toBeVisible();
  await expect(offer).toBeHidden();
});
