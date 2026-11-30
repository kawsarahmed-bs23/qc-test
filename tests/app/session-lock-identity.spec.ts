import { test, expect, signedOut } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { canSeedLocalDb, canUseIdentityDb } from '@utils/localDb';
import { endIdentitySessionsOf, liveIdentitySessionsOf, remainingQc1025Rows, removeQc1025Users, seedQc1025IdentityHostUser } from '@pages/session-lock.page';
import type { ThrowawayUser } from '@utils/throwawayUsers';

const TICKETS = '/#/tickets';
const TEST_BACKGROUND = 'https://example.com/qc1025-login-background.jpg';

test.describe('Session locked page with Identity sign-in (QC-1025)', { tag: ['@write', '@regression'] }, () => {
  test.use(signedOut);
  test.skip(
    !canSeedLocalDb() || !canUseIdentityDb() || !env.admin || !env.appApiUrl || !env.appUrl,
    "Needs the host's and Identity's local databases, ADMIN_EMAIL / ADMIN_PASSWORD (the throwaway user copies its password), APP_URL and APP_API_URL.",
  );

  let user: ThrowawayUser;

  test.beforeAll(() => {
    user = seedQc1025IdentityHostUser();
  });

  test.afterAll(() => {
    removeQc1025Users();
    expect(remainingQc1025Rows()).toEqual({ hostUsers: 0, identityUsers: 0 });
  });

  test('SLOCK-01 signing in again through the Identity window clears the lock, keeps the page and does not lock it again', async ({
    hostIdentitySignInPage,
    sessionLockPage,
    sessionKeepAlive,
    page,
    context,
  }) => {
    test.setTimeout(180_000);
    await hostIdentitySignInPage.signIn(user);
    await page.goto(TICKETS);
    await sessionLockPage.lockByIdleTimeout();
    await sessionLockPage.expectLocked('idle');
    await expect(sessionLockPage.message).toContainText(/Your session ended after \d+ minutes without activity\./);

    await sessionLockPage.unlockThroughIdentityWindow(context, user);

    await sessionLockPage.expectUnlocked();
    await expect(page).toHaveURL(/#\/tickets$/);
    await sessionLockPage.watchForLock();
    await sessionLockPage.recheckOnFocus();
    expect(await sessionKeepAlive.forceNext(), 'Identity knows the session the new sign-in made').toBe(200);
    await sessionLockPage.expectNotLockedSinceWatch();
    expect(await page.evaluate(() => !!localStorage.getItem('accessToken'))).toBe(true);
  });

  test('SLOCK-02 the Identity Sign in button has the primary colour and the lock shows the Company Settings login background', async ({
    hostIdentitySignInPage,
    sessionLockPage,
    page,
  }) => {
    await page.route(/\/api\/setting\/public\/company-settings$/, async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { data: Record<string, unknown> };
      body.data.loginBackgroundUrl = TEST_BACKGROUND;
      await route.fulfill({ response, json: body });
    });
    await hostIdentitySignInPage.signIn(user);
    await page.goto(TICKETS);
    await sessionLockPage.lockByIdleTimeout();
    await sessionLockPage.expectLocked('idle');

    const colours = await sessionLockPage.primaryButtonColours();
    expect(colours.button).toBe(colours.primary);
    expect(colours.button).not.toBe('rgb(255, 255, 255)');
    expect(await sessionLockPage.backgroundImage()).toContain(TEST_BACKGROUND);
  });

  test('SLOCK-03 signing out in another tab locks this page with the signed-out message', async ({
    hostIdentitySignInPage,
    sessionLockPage,
    page,
    context,
  }) => {
    await hostIdentitySignInPage.signIn(user);
    await page.goto(TICKETS);
    const other = await context.newPage();
    await other.goto(TICKETS);

    await other.evaluate(() => {
      localStorage.setItem('isLoggedOut', 'true');
      localStorage.removeItem('accessToken');
    });

    await sessionLockPage.expectLocked('signed-out');
    await expect(sessionLockPage.message).toContainText('You were signed out in another window or app.');
    await expect(sessionLockPage.message).not.toContainText('without activity');
    await other.close();
  });

  test('SLOCK-04 a session the server ends shows the server message, not the idle one', async ({ hostIdentitySignInPage, sessionLockPage, page }) => {
    await hostIdentitySignInPage.signIn(user);
    await page.goto(TICKETS);
    await page.evaluate(() => localStorage.setItem('refreshToken', 'revoked-refresh-token'));
    await page.route(/\/api\/(?!account\/)/, (route) => route.fulfill({ status: 401, contentType: 'application/json', body: '{}' }), { times: 1 });

    await page.goto('/#/jobs');

    await sessionLockPage.expectLocked('server');
    await expect(sessionLockPage.message).toContainText('Your session was ended by the server.');
  });

  test('SLOCK-05 an open page keeps the Identity session alive, and a session Identity already ended locks the page', async ({
    hostIdentitySignInPage,
    sessionKeepAlive,
    sessionLockPage,
    page,
  }) => {
    await hostIdentitySignInPage.signIn(user);
    await page.goto(TICKETS);
    expect(liveIdentitySessionsOf(user)).toBeGreaterThanOrEqual(1);

    await sessionLockPage.watchForLock();
    expect(await sessionKeepAlive.forceNext()).toBe(200);
    await sessionLockPage.expectNotLockedSinceWatch();

    expect(endIdentitySessionsOf(user)).toBeGreaterThanOrEqual(1);
    expect(await sessionKeepAlive.forceNext()).toBe(401);
    await sessionLockPage.expectLocked('server');
  });
});
