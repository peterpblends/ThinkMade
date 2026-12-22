import { expect, test } from '@playwright/test';
import { signUpAndVerify } from './helpers';

/**
 * A passkey added in Settings signs the listener back in. Uses Chromium's virtual authenticator (a stand-in for
 * Face ID or Touch ID), so it runs in the Chromium profiles only.
 */
test('add a passkey in Settings, then sign in with it', async ({ page, browserName, context }) => {
  test.skip(browserName !== 'chromium', 'virtual authenticator is Chromium-only');
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });

  await signUpAndVerify(page, 'passkey');
  await page.goto('/settings');
  const passkeys = page.locator('section', { has: page.getByRole('heading', { name: 'Passkeys' }) });
  await passkeys.getByRole('button', { name: 'Add a passkey' }).click();
  await expect(passkeys.getByRole('button', { name: 'Remove' })).toHaveCount(1);
  await expect(passkeys.getByRole('alert')).toHaveCount(0);

  // Signed out, the passkey alone signs the listener back in.
  await context.clearCookies();
  // The button, not the browser's passkey autofill (which would sign in on its own here).
  await page.addInitScript(() => {
    if (window.PublicKeyCredential) window.PublicKeyCredential.isConditionalMediationAvailable = async () => false;
  });
  await page.goto('/sign-in');
  await page.getByRole('button', { name: 'Sign in with a passkey' }).click();
  await expect(page.getByRole('heading', { name: 'What would you like to think through?' })).toBeVisible();
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
});

test('a listener signed in days ago confirms their password, then adds a passkey', async ({ page, browserName, context }) => {
  test.skip(browserName !== 'chromium', 'virtual authenticator is Chromium-only');
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  const email = await signUpAndVerify(page, 'passkey-old');
  // Age the session past a day, as on a phone that stays signed in.
  await page.request.post(`/api/_test/age-sessions?email=${encodeURIComponent(email)}`);
  await context.clearCookies({ name: /session_data/ });

  await page.goto('/settings');
  const passkeys = page.locator('section', { has: page.getByRole('heading', { name: 'Passkeys' }) });
  await passkeys.getByRole('button', { name: 'Add a passkey' }).click();
  await passkeys.getByLabel('Password').fill('correct-horse-battery');
  await passkeys.getByRole('button', { name: 'Continue' }).click();
  await passkeys.getByRole('button', { name: 'Add your passkey now' }).click();
  await expect(passkeys.getByRole('button', { name: 'Remove' })).toHaveCount(1);
  await expect(passkeys.getByRole('alert')).toHaveCount(0);
});
