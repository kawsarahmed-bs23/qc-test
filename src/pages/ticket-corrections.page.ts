import { expect, type Browser, type Locator, type Page } from '@playwright/test';
import { env, type Credentials } from '@config/env.config';
import { AppSignInPage } from '@pages/app.page';

/** QC-1291: Dispatch > Ticket Activity's ticket corrections (Reject, Attach) and the Vendor Portal's rejection reason. */
export class TicketCorrectionsPage {
  readonly attachDialog: Locator;
  readonly attachRows: Locator;
  private card: Locator;

  constructor(private readonly page: Page) {
    this.attachDialog = page.getByRole('dialog').filter({ hasText: 'Attach a ticket' });
    this.attachRows = this.attachDialog.locator('.attach-row');
    this.card = page.locator('.driver-card');
  }

  /** A sign-in of its own: the API sign-ins of a spec end the saved browser session. */
  async signIn(credentials: Credentials): Promise<void> {
    await signIn(this.page, credentials);
  }

  async openTruck(date: string, truck: string): Promise<void> {
    await this.page.goto(`/#/dispatch/tickets?date=${date}`);
    this.card = this.page.locator('.driver-card', { hasText: truck });
    await expect(this.card).toBeVisible({ timeout: 30_000 });
    await this.card.locator('.driver-row').click();
    await expect(this.card.locator('.ticket-detail-row').first()).toBeVisible();
  }

  load(sequence: number): Locator {
    return this.card.locator('.ticket-detail-row').filter({ has: this.page.locator('.ticket-seq', { hasText: new RegExp(`#${sequence}\\b`) }) });
  }

  async reject(sequence: number, reasonLabel: string): Promise<void> {
    await this.load(sequence).getByRole('button', { name: 'Reject' }).click();
    const dialog = this.page.getByRole('dialog').filter({ hasText: 'Reject ticket' });
    await expect(dialog.getByLabel('Reason (the Driver will see this)')).toBeVisible();
    await dialog.getByRole('combobox').click();
    await this.page.getByRole('option', { name: reasonLabel }).click();
    await dialog.getByRole('button', { name: 'Reject ticket' }).click();
    await expect(dialog).toBeHidden();
  }

  async openAttach(sequence: number): Promise<void> {
    await this.load(sequence).locator('.unattached-link').click();
    await expect(this.attachDialog).toBeVisible();
  }

  /** No file input and no upload button anywhere on the screen (Dispatch never uploads a ticket). */
  async expectNoUpload(): Promise<void> {
    await expect(this.page.locator('input[type="file"]')).toHaveCount(0);
    await expect(this.page.getByRole('main').getByRole('button', { name: /upload/i })).toHaveCount(0);
  }

  /** Signs the Vendor in in a browser context of its own and reads each ticket's page on the Vendor Portal. */
  async expectVendorPortalShows(browser: Browser, vendor: Credentials, tickets: { ticketId: number; text: string }[]): Promise<void> {
    const context = await browser.newContext({ baseURL: env.appUrl!, ignoreHTTPSErrors: env.ignoreHttpsErrors, storageState: { cookies: [], origins: [] } });
    try {
      const page = await context.newPage();
      await signIn(page, vendor);
      for (const ticket of tickets) {
        await page.goto(`/#/vendors/vendor-ticket/${ticket.ticketId}`);
        await expect.soft(page.getByText(ticket.text).first(), `Vendor Portal ticket ${ticket.ticketId}`).toBeVisible({ timeout: 20_000 });
      }
    } finally {
      await context.close();
    }
  }
}

async function signIn(page: Page, credentials: Credentials): Promise<void> {
  const signInPage = new AppSignInPage(page);
  await signInPage.open();
  await signInPage.signIn(credentials);
  await expect(page).not.toHaveURL(/#\/authentication/);
}
