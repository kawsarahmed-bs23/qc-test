import { expect, type BrowserContext, type Locator, type Page } from '@playwright/test';
import { env } from '@config/env.config';
import { markIdentityLog, resetLinkSince } from '@utils/identityLog';
import type { ThrowawayUser } from '@utils/throwawayUsers';
import { BasePage } from './base.page';
import { IdentityLoginPage, IdentityTwoStepPage } from './identity-login.page';
import { HostIdentitySignInPage } from './session-lock.page';

const EXPIRED_PATH = '/Account/Expired';
const ANTIFORGERY_FIELD = 'input[name="__RequestVerificationToken"]';

export const EXPIRED_TEXT = {
  en: {
    heading: 'This page has expired',
    continueMessage: (hostName: string) => `You left this page open too long. Click Continue to go back to ${hostName}.`,
    closeMessage: 'Close this page and open your site again.',
    continue: 'Continue',
  },
  es: {
    heading: 'Esta página ha caducado',
    continueMessage: (hostName: string) => `Dejó esta página abierta demasiado tiempo. Haga clic en Continuar para volver a ${hostName}.`,
    closeMessage: 'Cierre esta página y vuelva a abrir su sitio.',
    continue: 'Continuar',
  },
} as const;

/** Identity's "This page has expired" page (QC-1026), shown when a form post fails its anti-forgery check. */
export class IdentityExpiredPage extends BasePage {
  protected readonly path = EXPIRED_PATH;
  readonly title: Locator;
  readonly message: Locator;
  readonly continueButton: Locator;
  readonly footer: Locator;
  readonly spanishFlag: Locator;

  constructor(page: Page) {
    super(page);
    this.title = page.locator('#page-heading');
    this.message = page.locator('.daxa-form .title p');
    this.continueButton = page.locator('#expired-continue');
    this.footer = page.locator('.daxa-form .or span');
    this.spanishFlag = page.locator('form.qc-language button[value^="es"]');
  }

  async open(returnUrl: string): Promise<void> {
    await this.page.goto(`${env.identityUrl}${EXPIRED_PATH}?returnUrl=${encodeURIComponent(returnUrl)}`);
  }

  async expectShown(language: keyof typeof EXPIRED_TEXT = 'en'): Promise<void> {
    await expect(this.page).toHaveURL(new RegExp(`^${escapeRegExp(env.identityUrl)}${EXPIRED_PATH}`, 'i'));
    await expect(this.title).toHaveText(EXPIRED_TEXT[language].heading);
  }

  async expectContinueTo(siteUrl: string, hostName: string, language: keyof typeof EXPIRED_TEXT = 'en'): Promise<void> {
    await this.expectShown(language);
    await expect(this.message).toHaveText(EXPIRED_TEXT[language].continueMessage(hostName));
    await expect(this.continueButton).toHaveAttribute('href', siteUrl);
    await expect(this.continueButton).toHaveText(EXPIRED_TEXT[language].continue);
    await expect(this.footer).toContainText(hostName);
  }

  /** The link's token (its `t` value) must not be copied into the expired page's address. */
  expectAddressWithoutTokenOf(link: string): void {
    const token = new URL(link).searchParams.get('t');
    expect(token, 'the link carries a token').toBeTruthy();
    expect(this.page.url(), 'the expired page address carries no token').not.toContain(token!);
  }

  async expectNoContinue(): Promise<void> {
    await this.expectShown();
    await expect(this.message).toHaveText(EXPIRED_TEXT.en.closeMessage);
    await expect(this.continueButton).toHaveCount(0);
    await expect(this.footer).toContainText('QuarryConnect');
  }

  /** The brand on the card footer, read on the expired page or on the sign-in page before it. */
  async brandName(): Promise<string> {
    await expect(this.page).toHaveURL(new RegExp(`^${escapeRegExp(env.identityUrl)}/`, 'i'), { timeout: 30_000 });
    await expect(this.footer).toBeVisible();
    const text = (await this.footer.innerText()).replace(/\s+/g, ' ').trim();
    const match = text.match(/^©\d{4} (.+?) - /);
    if (!match) throw new Error(`Unexpected card footer: ${text}`);
    return match[1];
  }

  hostSiteUrl(): string {
    return `${new URL(env.appUrl!).origin}/`;
  }

  async switchToSpanish(): Promise<void> {
    await this.spanishFlag.click();
  }
}

/** Replaces the anti-forgery token of the form that holds `field`, as a token issued before a sign-in elsewhere or long ago would be. */
export async function makeFormTokenStale(page: Page, field: Locator): Promise<void> {
  await field.evaluate((input, selector) => {
    const token = (input as HTMLInputElement).form?.querySelector<HTMLInputElement>(selector);
    if (!token) throw new Error('The form has no anti-forgery token.');
    token.value = 'stale-token';
  }, ANTIFORGERY_FIELD);
}

/** From Identity's sign-in page (reached from a host), asks for a reset link with the host's return address and returns the link. */
export async function requestResetLinkFromSignIn(page: Page, email: string): Promise<string> {
  await page.getByRole('link', { name: /forgot password/i }).click();
  await page.locator('#Input_Email').fill(email);
  const mark = markIdentityLog();
  await page.locator('form:has(#Input_Email) button[type="submit"]').click();
  await expect(page).toHaveURL(/\/Account\/ForgotPasswordConfirmation/i);
  let link: string | null = null;
  await expect.poll(() => (link = resetLinkSince(mark, email)), { message: 'reset link in the Identity log' }).not.toBeNull();
  return link!;
}

/** Signs in on Identity with a stale token and waits for the page that answers the post. */
export async function postStaleSignIn(page: Page, email: string, password: string): Promise<void> {
  const login = new IdentityLoginPage(page);
  await login.expectVisible();
  await login.email.fill(email);
  await login.password.fill(password);
  await makeFormTokenStale(page, login.password);
  await login.submitAnyLanguage.click();
}

/** Opens a reset link, fills a new password and posts it with a stale token. */
export async function postStaleResetPassword(page: Page, link: string, password: string): Promise<void> {
  await page.goto(link);
  const field = page.locator('#Input_Password');
  await field.fill(password);
  await page.locator('#Input_ConfirmPassword').fill(password);
  await makeFormTokenStale(page, field);
  await page.locator('form:has(#Input_Password) button[type="submit"]').click();
}

export async function expectResetLinkUnused(page: Page, link: string): Promise<void> {
  await page.goto(link);
  await expect(page.locator('#Input_Password'), 'the reset link was not used').toBeVisible();
}

/** Posts the sign-in page's passkey-options handler from script with a stale token and returns the status. */
export async function postStaleFromScript(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const response = await fetch('/Account/Login?handler=PasskeyOptions', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { RequestVerificationToken: 'stale-token' },
      redirect: 'manual',
    });
    return response.status;
  });
}

/** Signs in with the password, then posts the two-step page with a stale token. */
export async function postStaleTwoStep(page: Page, user: ThrowawayUser): Promise<void> {
  const login = new IdentityLoginPage(page);
  const twoStep = new IdentityTwoStepPage(page);
  const twoStepUrl = new RegExp(`^${escapeRegExp(env.identityUrl)}/Account/LoginWith2fa`, 'i');
  await expect
    .poll(
      async () => {
        if (twoStepUrl.test(page.url())) return true;
        if (page.url().startsWith(`${env.identityUrl}/Account/Login`) && (await login.password.isVisible().catch(() => false))) {
          await login.signIn(user).catch(() => undefined);
        }
        return false;
      },
      { timeout: 90_000, message: 'the host step-up reaches the two-step page' },
    )
    .toBe(true);
  await twoStep.expectVisible();
  await makeFormTokenStale(page, twoStep.submit);
  await twoStep.submit.click();
}

/** Signs the user in to the host in a second tab of the same browser, so the Identity cookie changes under the first tab. */
export async function signInOnAnotherTab(context: BrowserContext, user: ThrowawayUser): Promise<void> {
  const other = await context.newPage();
  try {
    await new HostIdentitySignInPage(other).signIn(user);
  } finally {
    await other.close();
  }
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Clicks Continue and follows the host back through Identity. Returns the Identity pages that asked for input on the way. */
export async function continueToHostSignedIn(page: Page, expired: IdentityExpiredPage): Promise<string[]> {
  const identityOrigin = new URL(env.identityUrl).origin;
  const asked: string[] = [];
  const watch = (frame: { url(): string; parentFrame(): unknown }) => {
    const url = frame.url();
    if (frame.parentFrame() === null && url.startsWith(identityOrigin) && /\/Account\/(Login|LoginWith2fa)/i.test(url)) asked.push(new URL(url).pathname);
  };
  page.on('framenavigated', watch);
  try {
    await expired.continueButton.click();
    await expect(page).toHaveURL(new RegExp(`^${escapeRegExp(new URL(env.appUrl!).origin)}`));
    const identityButton = page.getByRole('button', { name: 'Sign in with QuarryConnect' });
    const signedIn = () => page.evaluate(() => !!localStorage.getItem('accessToken')).catch(() => false);
    await expect
      .poll(
        async () => {
          if (await signedIn()) return true;
          if (await identityButton.isVisible().catch(() => false)) await identityButton.click().catch(() => undefined);
          return false;
        },
        { timeout: 60_000, message: 'the host signs the user in again through Identity' },
      )
      .toBe(true);
    await expect(page).not.toHaveURL(/#\/authentication/);
  } finally {
    page.off('framenavigated', watch);
  }
  return asked;
}
