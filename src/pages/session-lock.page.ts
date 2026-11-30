import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { env } from '@config/env.config';
import { queryIdentityDb, querySingleValue, runIdentitySeedScript, runSeedScript } from '@utils/localDb';
import { newAuthenticatorKey } from '@utils/totp';
import type { ThrowawayUser } from '@utils/throwawayUsers';
import { IdentityLoginPage, IdentityTwoStepPage } from './identity-login.page';
import { LAST_ACTIVITY_KEY } from './session-idle.page';
import { BasePage } from './base.page';

export const QC1025_EMAIL = 'e2e.qc1025.lock@quarryconnect.test';
const QC1025_EMAIL_LIKE = 'e2e.qc1025.%@quarryconnect.test';
const KEEP_ALIVE_KEY = 'qc_keep_alive_at';
const SIGN_IN_TIMEOUT = 90_000;

export type LockReason = 'idle' | 'signed-out' | 'server';

/** Seeds an Identity user with two-step verification and the matching host admin (EULA accepted), so it signs in to the host through Identity. */
export function seedQc1025IdentityHostUser(): ThrowawayUser {
  if (!env.admin) {
    throw new Error('ADMIN_EMAIL / ADMIN_PASSWORD are not set; the throwaway user copies that password.');
  }
  removeQc1025Users();
  const authenticatorKey = newAuthenticatorKey();
  runIdentitySeedScript('identity-qc1025-user.apply.sql', {
    Email: QC1025_EMAIL,
    SourceEmail: env.admin.email,
    LastName: 'QC-1025 Admin',
    TwoFactor: '1',
    AuthenticatorKey: authenticatorKey,
  });
  const userId = queryIdentityDb(`SELECT Id FROM auth.Users WHERE NormalizedEmail = UPPER(N'${QC1025_EMAIL}')`);
  if (!userId) {
    throw new Error(`The throwaway Identity user ${QC1025_EMAIL} was not created.`);
  }
  runSeedScript('host-qc1025-user.apply.sql', { UserId: userId, Email: QC1025_EMAIL, Eula: 'accepted' });
  return { email: QC1025_EMAIL, password: env.admin.password, userId, authenticatorKey };
}

export function removeQc1025Users(): void {
  runSeedScript('host-qc1025.remove.sql');
  runIdentitySeedScript('identity-qc1025.remove.sql', { EmailLike: QC1025_EMAIL_LIKE });
}

export function remainingQc1025Rows(): { hostUsers: number; identityUsers: number } {
  return {
    hostUsers: Number(querySingleValue(`SELECT COUNT(*) FROM auth.Users WHERE NormalizedEmail LIKE N'E2E.QC1025.%@QUARRYCONNECT.TEST'`)),
    identityUsers: Number(queryIdentityDb(`SELECT COUNT(*) FROM auth.Users WHERE NormalizedEmail LIKE N'E2E.QC1025.%@QUARRYCONNECT.TEST'`)),
  };
}

/** Ends the user's live Identity sessions in Identity's database, as Identity's own idle sweep does, without the back-channel call. */
export function endIdentitySessionsOf(user: ThrowawayUser): number {
  return Number(
    queryIdentityDb(
      `UPDATE s SET Ended = SYSUTCDATETIME(), EndReason = N'TimedOut' FROM app.UserSessions s JOIN auth.Users u ON s.SubjectID = CONVERT(nvarchar(36), u.UserUUID) ` +
        `WHERE u.Id = N'${user.userId}' AND s.Ended IS NULL; SELECT @@ROWCOUNT`,
    ),
  );
}

export function liveIdentitySessionsOf(user: ThrowawayUser): number {
  return Number(
    queryIdentityDb(
      `SELECT COUNT(*) FROM app.UserSessions s JOIN auth.Users u ON s.SubjectID = CONVERT(nvarchar(36), u.UserUUID) WHERE u.Id = N'${user.userId}' AND s.Ended IS NULL`,
    ),
  );
}

/** Signs in on Identity's pages (password, then the two-step code when asked) until the page is back on the host app or closes. */
export async function signInOnIdentity(page: Page, user: ThrowawayUser): Promise<void> {
  const identityOrigin = new URL(env.identityUrl).origin;
  const appOrigin = new URL(env.appUrl!).origin;
  const login = new IdentityLoginPage(page);
  const twoStep = new IdentityTwoStepPage(page);
  const deadline = Date.now() + SIGN_IN_TIMEOUT;
  const signedIn = () => page.evaluate(() => !!localStorage.getItem('accessToken')).catch(() => false);
  while (!page.isClosed() && Date.now() < deadline) {
    const url = page.url();
    try {
      if (url.startsWith(`${identityOrigin}/Account/LoginWith2fa`)) {
        await twoStep.verify(user.authenticatorKey!);
      } else if (url.startsWith(`${identityOrigin}/Account/Login`) && (await login.password.isVisible())) {
        await login.signIn(user);
      } else if (url.startsWith(appOrigin) && !/[?&]code=/.test(url) && !/#\/authentication/.test(url) && (await signedIn())) {
        return;
      }
    } catch (error) {
      if (page.isClosed()) return;
      if (!/navigat|context was destroyed|Target .*closed/i.test(String(error))) throw error;
    }
    await page.waitForEvent('framenavigated', { timeout: 1_000 }).catch(() => undefined);
  }
}

export class HostIdentitySignInPage extends BasePage {
  protected readonly path = '/#/authentication';
  readonly identityButton: Locator;

  constructor(page: Page) {
    super(page);
    this.identityButton = page.getByRole('button', { name: 'Sign in with QuarryConnect' });
  }

  async signIn(user: ThrowawayUser): Promise<void> {
    await this.page.goto(this.path);
    await this.identityButton.click();
    await signInOnIdentity(this.page, user);
    await expect(this.page).not.toHaveURL(/#\/authentication/, { timeout: 30_000 });
    await expect.poll(() => this.page.evaluate(() => localStorage.getItem('accessToken')), { timeout: 30_000 }).toBeTruthy();
  }
}

export class SessionLockPage extends BasePage {
  protected readonly path = '/#/tickets';
  readonly overlay: Locator;
  readonly area: Locator;
  readonly title: Locator;
  readonly message: Locator;
  readonly identityButton: Locator;
  readonly waiting: Locator;

  constructor(page: Page) {
    super(page);
    this.overlay = page.locator('app-lock-screen');
    this.area = page.getByRole('dialog', { name: 'Session locked' });
    this.title = page.locator('#lock-screen-title');
    this.message = page.locator('#lock-screen-message');
    this.identityButton = page.locator('#lock-screen-identity');
    this.waiting = page.locator('#lock-screen-waiting');
  }

  async lockByIdleTimeout(): Promise<void> {
    await this.page.evaluate((key) => localStorage.setItem(key, String(Date.now() - 24 * 3_600_000)), LAST_ACTIVITY_KEY);
  }

  async expectLocked(reason: LockReason): Promise<void> {
    await expect(this.title).toHaveText('Session locked', { timeout: 30_000 });
    await expect(this.message).toHaveAttribute('data-reason', reason);
  }

  async expectUnlocked(): Promise<void> {
    await expect(this.overlay).toHaveCount(0, { timeout: 30_000 });
  }

  /** Clicks Sign in, finishes the sign-in in the Identity window that opens, and waits for that window to close. */
  async unlockThroughIdentityWindow(context: BrowserContext, user: ThrowawayUser): Promise<void> {
    const opened = context.waitForEvent('page');
    await this.identityButton.click();
    const popup = await opened;
    await signInOnIdentity(popup, user);
    if (!popup.isClosed()) {
      await popup.waitForEvent('close', { timeout: 30_000 });
    }
  }

  /** Starts recording whether the lock covers the page from now on (a focus check, the session hub or a 401 would do it). */
  async watchForLock(): Promise<void> {
    await this.page.evaluate(() => {
      const w = window as { qcLockSeen?: boolean };
      w.qcLockSeen = !!document.querySelector('app-lock-screen');
      new MutationObserver(() => {
        if (document.querySelector('app-lock-screen')) w.qcLockSeen = true;
      }).observe(document.body, { childList: true, subtree: true });
    });
  }

  async expectNotLockedSinceWatch(): Promise<void> {
    await expect(this.overlay).toHaveCount(0);
    expect(await this.page.evaluate(() => (window as { qcLockSeen?: boolean }).qcLockSeen)).toBe(false);
  }

  async recheckOnFocus(): Promise<void> {
    await this.page.evaluate(() => window.dispatchEvent(new Event('focus')));
  }

  primaryButtonColours(): Promise<{ button: string; primary: string }> {
    return this.identityButton.evaluate((button) => {
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--daxaColor)';
      document.body.appendChild(probe);
      const primary = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return { button: getComputedStyle(button).backgroundColor, primary };
    });
  }

  backgroundImage(): Promise<string> {
    return this.area.evaluate((area) => getComputedStyle(area).backgroundImage);
  }

  /** Makes the next keep-alive due now and waits for the call it sends. */
  async forceKeepAlive(): Promise<number> {
    const call = this.page.waitForResponse((response) => response.url().endsWith('/api/account/keepalive'), { timeout: 15_000 });
    await this.page.evaluate((key) => localStorage.setItem(key, '0'), KEEP_ALIVE_KEY);
    return (await call).status();
  }
}
