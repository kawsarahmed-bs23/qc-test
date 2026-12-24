// QC-1282 (QA TC-07, TC-08, TC-09): until a user accepts the live Terms of Use and Privacy Policy the Host shows only the
// agreement page and the Host API refuses their other calls with 403 terms-not-accepted. Local only: every user is an
// e2e.qc888.*@quarryconnect.test throwaway from the QC-888 seed (seed/host-qc888-user.apply.sql and
// seed/identity-qc888-user.apply.sql), removed with their acceptances by host-qc888.remove.sql / identity-qc888.remove.sql.
import type { APIResponse } from '@playwright/test';
import { test, expect } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { TERMS_REFUSAL_MESSAGE, TERMS_REFUSAL_REASON, TermsGateApi } from '@api/terms-gate.api';
import {
  AppUserSession,
  CUSTOMER_ORGANISATION_ID,
  EULA_ROUTE,
  HOST_ORGANISATION_ID,
  SignUserAgreementPage,
  eulaDbState,
  remainingQc888Rows,
  removeQc888Users,
  seedQc888User,
  type Qc888User,
} from '@pages/user-eula.page';
import { canSeedLocalDb, canUseIdentityDb } from '@utils/localDb';

const AGREEMENT_URL = new RegExp(`#${EULA_ROUTE}$`);
const DASHBOARD_URL = /#\/dashboard\/main$/;

async function expectTermsRefusal(response: APIResponse): Promise<void> {
  expect(response.status(), `status of ${new URL(response.url()).pathname}`).toBe(403);
  const body = await response.json();
  expect(body.data?.reason).toBe(TERMS_REFUSAL_REASON);
  expect(body.errors).toEqual([TERMS_REFUSAL_MESSAGE]);
}

test.describe('Nothing of the Host is usable before the Terms are accepted (QC-1282)', { tag: ['@write', '@regression'] }, () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(
    !canSeedLocalDb() || !canUseIdentityDb() || !env.admin || !env.appApiUrl,
    "Needs the host's and Identity's local databases, ADMIN_EMAIL / ADMIN_PASSWORD for the throwaway users and APP_API_URL.",
  );

  let gated: Qc888User;
  let customer: Qc888User;
  let leaver: Qc888User;
  let accepted: Qc888User;
  let photo: Qc888User;
  let expired: Qc888User;
  let rejecter: Qc888User;
  let session: AppUserSession | undefined;

  test.beforeAll(() => {
    removeQc888Users();
    gated = seedQc888User({ name: 'gate-admin', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none', canSignIn: true });
    customer = seedQc888User({ name: 'gate-customer', role: 'Customer', organisationId: CUSTOMER_ORGANISATION_ID, eula: 'none', canSignIn: true });
    leaver = seedQc888User({ name: 'gate-leaver', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none', canSignIn: true });
    accepted = seedQc888User({ name: 'gate-accepted', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'accepted', canSignIn: true });
    photo = seedQc888User({ name: 'gate-photo', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none', canSignIn: true });
    rejecter = seedQc888User({ name: 'gate-rejecter', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none', canSignIn: true });
    expired = seedQc888User({ name: 'gate-expired', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none', canSignIn: true });
  });

  test.afterAll(async () => {
    await session?.close();
    removeQc888Users();
    expect(remainingQc888Rows(), 'no e2e.qc888 host users or EULA signatures are left').toBe(0);
  });

  test('GATE-01 (TC-07) a user with no acceptance lands on the agreement page with no menu or header, and every other page leads back to it', async ({
    browser,
  }) => {
    session = await AppUserSession.signIn(browser, gated.signIn!);
    const { page, agreement } = session;

    await agreement.expectVisible();
    await agreement.expectNoAppShell();
    await expect(agreement.signOut).toBeVisible();

    for (const route of ['/#/invoices', '/#/dashboard/main', '/#/jobs']) {
      await page.goto(route);
      await expect(page, `${route} leads back to the agreement`).toHaveURL(AGREEMENT_URL, { timeout: 30_000 });
      await agreement.expectNoAppShell();
    }

    await page.goto('/#/invoices');
    await page.reload();
    await agreement.expectVisible();
    await agreement.expectNoAppShell();
    expect(eulaDbState(gated.userId)).toEqual({ rejected: false, rejectedOn: null, signatures: 0, audits: 0 });
  });

  test("GATE-02 (TC-08) with that user's token the API refuses the invoice searches with 403 terms-not-accepted, and allows only the agreement calls", async () => {
    const api = new TermsGateApi(session!.page);

    await expectTermsRefusal(await api.searchInvoices('customer/invoice-search'));
    await expectTermsRefusal(await api.searchInvoices('invoice/search'));

    const check = await api.checkUserEulaSign();
    expect(check.status()).toBe(200);
    expect((await check.json()).data.hasLastEULABeenSigned).toBe(false);
    expect((await api.signUserEula()).status()).toBe(200);

    await expectTermsRefusal(await api.searchInvoices('customer/invoice-search', { 'X-Device-Id': 'e2e-qc1282-device' }));

    const asDriverApp = await api.searchInvoices('customer/invoice-search', {
      'X-Device-Id': 'e2e-qc1282-device',
      'User-Agent': 'QuarryConnectDriver/3.1.0',
    });
    test.info().annotations.push({ type: 'driver-app-headers', description: `answered ${asDriverApp.status()}` });
    expect([401, 403], 'headers alone never exempt').toContain(asDriverApp.status());
  });

  test('GATE-03 (TC-09) a second tab also ends on the agreement; accepting in one tab moves both to the dashboard without a reload, and the API then answers 200', async () => {
    const { page, context, agreement } = session!;
    const second = await context.newPage();
    const secondAgreement = new SignUserAgreementPage(second);
    await second.goto('/');
    await secondAgreement.expectVisible();
    await secondAgreement.expectNoAppShell();
    await second.evaluate(() => ((window as unknown as { e2eNoReload?: boolean }).e2eNoReload = true));

    await page.bringToFront();
    await agreement.acceptAgreement();
    await expect(page).toHaveURL(DASHBOARD_URL, { timeout: 30_000 });
    await agreement.expectAppShell();

    await expect(second, 'the other tab leaves the agreement too').toHaveURL(DASHBOARD_URL, { timeout: 30_000 });
    await secondAgreement.expectAppShell();
    expect(await second.evaluate(() => (window as unknown as { e2eNoReload?: boolean }).e2eNoReload), 'the other tab was not reloaded').toBe(true);

    expect(eulaDbState(gated.userId)).toMatchObject({ rejected: false, signatures: 1 });
    expect((await new TermsGateApi(page).searchInvoices('invoice/search')).status()).toBe(200);
    await session!.close();
    session = undefined;
  });

  test('GATE-03b (TC-08) a customer is refused the customer invoice search before accepting and answered 200 after', async ({ browser }) => {
    const own = await AppUserSession.signIn(browser, customer.signIn!);
    try {
      await own.agreement.expectVisible();
      await own.agreement.expectNoAppShell();
      const api = new TermsGateApi(own.page);
      await expectTermsRefusal(await api.searchInvoices('customer/invoice-search'));

      await own.agreement.acceptAgreement();
      await expect(own.page).toHaveURL(/#\/dashboard\/customer-dashboard$/, { timeout: 30_000 });
      expect((await api.searchInvoices('customer/invoice-search')).status()).toBe(200);
    } finally {
      await own.close();
    }
  });

  test('GATE-04 Sign out on the agreement page signs the user out and records no rejection', async ({ browser }) => {
    const before = eulaDbState(leaver.userId);
    expect(before).toEqual({ rejected: false, rejectedOn: null, signatures: 0, audits: 0 });

    const own = await AppUserSession.signIn(browser, leaver.signIn!);
    try {
      await own.agreement.expectVisible();
      const rejects: string[] = [];
      own.page.on('request', (request) => {
        if (/\/usersignedeulas\/reject$/i.test(new URL(request.url()).pathname)) rejects.push(request.url());
      });

      await own.agreement.signOut.click();
      await own.expectSignedOut();

      expect(rejects, 'no reject request is sent').toEqual([]);
      expect(eulaDbState(leaver.userId)).toEqual(before);
    } finally {
      await own.close();
    }
  });

  test('GATE-05 a user who accepted the live version signs in to the dashboard with no agreement page', async ({ browser }) => {
    const own = await AppUserSession.signIn(browser, accepted.signIn!);
    try {
      await expect(own.page).toHaveURL(DASHBOARD_URL, { timeout: 30_000 });
      await own.agreement.expectAppShell();
      await expect(own.agreement.root).toHaveCount(0);

      await own.page.goto('/#/invoices');
      await own.page.reload();
      await own.agreement.expectAppShell();
      await expect(own.page).toHaveURL(/#\/invoices$/);
      expect((await new TermsGateApi(own.page).searchInvoices('invoice/search')).status()).toBe(200);
      expect(eulaDbState(accepted.userId)).toMatchObject({ signatures: 1 });
    } finally {
      await own.close();
    }
  });

  test('GATE-06 the header loads the profile photo after Accept without a reload, and never asks before it', async ({ browser }) => {
    const own = await AppUserSession.signIn(browser, photo.signIn!);
    try {
      const photoCalls: number[] = [];
      own.page.on('response', (response) => {
        if (/\/api\/my-profile\/profile-image$/i.test(new URL(response.url()).pathname)) photoCalls.push(response.status());
      });
      await own.agreement.expectVisible();
      await own.page.waitForTimeout(1_000);
      expect(photoCalls, 'no photo call before Accept').toEqual([]);

      const loaded = own.page.waitForResponse((response) => /\/api\/my-profile\/profile-image$/i.test(new URL(response.url()).pathname), { timeout: 30_000 });
      await own.page.evaluate(() => ((window as unknown as { e2eNoReload?: boolean }).e2eNoReload = true));
      await own.agreement.acceptAgreement();
      const status = (await loaded).status();
      test.info().annotations.push({ type: 'profile-image', description: `answered ${status} after Accept` });
      expect(status, 'the photo is asked for after Accept and not refused for the Terms').not.toBe(403);
      await expect(own.page).toHaveURL(DASHBOARD_URL, { timeout: 30_000 });
      expect(await own.page.evaluate(() => (window as unknown as { e2eNoReload?: boolean }).e2eNoReload), 'no reload').toBe(true);
      expect(photoCalls.filter((status) => status === 403), 'no refused photo call').toEqual([]);
    } finally {
      await own.close();
    }
  });

  test('GATE-07 when the session ends on the agreement page, Accept leads to the lock screen or sign-in, not a silent no-op', async ({ browser }) => {
    const own = await AppUserSession.signIn(browser, expired.signIn!);
    try {
      await own.agreement.expectVisible();
      expect((await new TermsGateApi(own.page).logout()).status(), 'the session is ended on the server').toBeLessThan(300);

      await own.agreement.agree.click();
      await own.agreement.accept.click();

      const locked = own.page.locator('app-lock-screen');
      await expect
        .poll(async () => (await locked.isVisible()) || /#\/authentication/.test(own.page.url()) || own.page.url().startsWith(env.identityUrl), {
          timeout: 30_000,
          message: 'the app locks or goes to sign-in',
        })
        .toBe(true);
      expect(eulaDbState(expired.userId), 'nothing was accepted').toMatchObject({ signatures: 0 });
    } finally {
      await own.close();
    }
  });

  test('GATE-08 (TC-10) Reject signs out through Identity and the app sign-in page says why', async ({ browser }) => {
    const own = await AppUserSession.signIn(browser, rejecter.signIn!);
    try {
      await own.agreement.expectVisible();
      await own.agreement.rejectAgreement();

      await expect(own.page, 'back in the app after the Identity sign-out').toHaveURL(/#\/authentication/, { timeout: 30_000 });
      await expect(own.page.locator('app-sign-in')).toContainText(TERMS_REFUSAL_MESSAGE, { timeout: 15_000 });
      expect(eulaDbState(rejecter.userId)).toMatchObject({ rejected: true, signatures: 0 });
    } finally {
      await own.close();
    }
  });
});
