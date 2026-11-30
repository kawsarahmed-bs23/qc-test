import { test, expect, signedOut } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { canSeedLocalDb, canUseIdentityDb } from '@utils/localDb';
import { canReadIdentityLog } from '@utils/identityLog';
import { remainingQc1025Rows, removeQc1025Users, seedQc1025IdentityHostUser, signInOnIdentity } from '@pages/session-lock.page';
import {
  continueToHostSignedIn,
  expectResetLinkUnused,
  postStaleFromScript,
  postStaleResetPassword,
  postStaleSignIn,
  postStaleTwoStep,
  requestResetLinkFromSignIn,
  signInOnAnotherTab,
} from '@pages/session-expired.page';
import type { ThrowawayUser } from '@utils/throwawayUsers';

const MADE_UP_RETURN_URL =
  '/connect/authorize/callback?client_id=e2e-made-up-client&redirect_uri=https%3A%2F%2Fevil.example%2F&response_type=code&scope=openid';

test.describe('Identity "This page has expired" page (QC-1026)', { tag: ['@regression', '@auth'] }, () => {
  test.use(signedOut);
  test.skip(
    !canSeedLocalDb() || !canUseIdentityDb() || !env.admin || !env.appUrl,
    "Needs the host's and Identity's local databases, ADMIN_EMAIL / ADMIN_PASSWORD (the throwaway user copies its password) and APP_URL.",
  );

  let user: ThrowawayUser;

  test.beforeAll(() => {
    user = seedQc1025IdentityHostUser();
  });

  test.afterAll(() => {
    removeQc1025Users();
    expect(remainingQc1025Rows()).toEqual({ hostUsers: 0, identityUsers: 0 });
  });

  test(
    'EXPIRED-01 a sign-in posted after signing in in another tab shows the expired page, and Continue returns to the host signed in with no more typing',
    { tag: ['@write'] },
    async ({ hostIdentitySignInPage, identityExpiredPage, page, context }) => {
      test.setTimeout(180_000);
      await hostIdentitySignInPage.goto();
      await hostIdentitySignInPage.identityButton.click();
      const hostName = await identityExpiredPage.brandName();

      await signInOnAnotherTab(context, user);
      await postStaleSignIn(page, user.email, user.password);

      await identityExpiredPage.expectContinueTo(identityExpiredPage.hostSiteUrl(), hostName);
      const asked = await continueToHostSignedIn(page, identityExpiredPage);
      expect(asked, 'Identity asked for nothing on the way back').toEqual([]);
    },
  );

  test(
    'EXPIRED-02 a stale sign-in token alone shows the expired page, and Continue leads to a sign-in page that works',
    { tag: ['@write'] },
    async ({ hostIdentitySignInPage, identityExpiredPage, page }) => {
      test.setTimeout(180_000);
      await hostIdentitySignInPage.goto();
      await hostIdentitySignInPage.identityButton.click();
      const hostName = await identityExpiredPage.brandName();

      await postStaleSignIn(page, user.email, user.password);
      await identityExpiredPage.expectContinueTo(identityExpiredPage.hostSiteUrl(), hostName);

      await identityExpiredPage.continueButton.click();
      await hostIdentitySignInPage.identityButton.click();
      await signInOnIdentity(page, user);
      await expect.poll(() => page.evaluate(() => !!localStorage.getItem('accessToken'))).toBe(true);
      await expect(page).not.toHaveURL(/#\/authentication/);
    },
  );

  test('EXPIRED-03 a made-up client_id or an outside address shows no Continue button, only "Close this page and open your site again."', async ({
    identityExpiredPage,
  }) => {
    await identityExpiredPage.open(MADE_UP_RETURN_URL);
    await identityExpiredPage.expectNoContinue();

    await identityExpiredPage.open('https://evil.example/');
    await identityExpiredPage.expectNoContinue();
  });

  test('EXPIRED-04 the expired page speaks Spanish', async ({ hostIdentitySignInPage, identityExpiredPage, page }) => {
    await hostIdentitySignInPage.goto();
    await hostIdentitySignInPage.identityButton.click();
    const hostName = await identityExpiredPage.brandName();
    await postStaleSignIn(page, 'nobody@example.test', 'not-a-password');
    await identityExpiredPage.expectContinueTo(identityExpiredPage.hostSiteUrl(), hostName);

    await identityExpiredPage.switchToSpanish();

    await identityExpiredPage.expectContinueTo(identityExpiredPage.hostSiteUrl(), hostName, 'es');
  });

  test(
    'EXPIRED-05 a stale two-step code post shows the expired page with Continue to the host',
    { tag: ['@write'] },
    async ({ hostIdentitySignInPage, identityExpiredPage, page }) => {
      test.setTimeout(120_000);
      await hostIdentitySignInPage.goto();
      await hostIdentitySignInPage.identityButton.click();
      const hostName = await identityExpiredPage.brandName();

      await postStaleTwoStep(page, user);

      await identityExpiredPage.expectContinueTo(identityExpiredPage.hostSiteUrl(), hostName);
    },
  );

  test(
    'EXPIRED-06 a stale reset-password post shows the expired page with Continue to the host and leaves the link unused',
    { tag: ['@write'] },
    async ({ hostIdentitySignInPage, identityExpiredPage, page }) => {
      test.skip(!canReadIdentityLog(), 'Needs IDENTITY_LOG_DIR to read the reset link.');
      test.setTimeout(120_000);
      await hostIdentitySignInPage.goto();
      await hostIdentitySignInPage.identityButton.click();
      const hostName = await identityExpiredPage.brandName();
      const link = await requestResetLinkFromSignIn(page, user.email);

      await postStaleResetPassword(page, link, 'Expired-Reset-1!');

      await identityExpiredPage.expectContinueTo(identityExpiredPage.hostSiteUrl(), hostName);
      identityExpiredPage.expectAddressWithoutTokenOf(link);
      await expectResetLinkUnused(page, link);
    },
  );

  test('EXPIRED-07 a script post with a stale token still gets HTTP 400, not the expired page', async ({ hostIdentitySignInPage, page }) => {
    await hostIdentitySignInPage.goto();
    await hostIdentitySignInPage.identityButton.click();

    expect(await postStaleFromScript(page)).toBe(400);
  });
});
