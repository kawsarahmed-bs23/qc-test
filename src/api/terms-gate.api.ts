import type { APIResponse, Page } from '@playwright/test';
import { env } from '@config/env.config';

export const TERMS_REFUSAL_REASON = 'terms-not-accepted';
export const TERMS_REFUSAL_MESSAGE = 'The Terms of Use and Privacy Policy must be accepted to use Quarry Connect Software.';

export type InvoiceSearchArea = 'customer/invoice-search' | 'invoice/search';

/**
 * Host API calls behind the Terms gate (QC-1282). They go through the signed-in page's own request context with its access
 * token, because the API also checks the token's IP address and User-Agent.
 */
export class TermsGateApi {
  constructor(private readonly page: Page) {}

  async searchInvoices(area: InvoiceSearchArea, extraHeaders: Record<string, string> = {}): Promise<APIResponse> {
    return this.page.request.post(`${apiUrl()}/api/${area}`, { headers: { ...(await this.headers()), ...extraHeaders }, data: { page: 1, pageSize: 10 } });
  }

  async checkUserEulaSign(): Promise<APIResponse> {
    return this.page.request.get(`${apiUrl()}/api/account/checkusereulasign`, { headers: await this.headers() });
  }

  async signUserEula(): Promise<APIResponse> {
    return this.page.request.get(`${apiUrl()}/api/usersignedeulas/signusereula`, { headers: await this.headers() });
  }

  async logout(): Promise<APIResponse> {
    return this.page.request.post(`${apiUrl()}/api/account/logout`, { headers: await this.headers(), data: {} });
  }

  private async headers(): Promise<Record<string, string>> {
    const token = await this.page.evaluate(() => localStorage.getItem('accessToken'));
    if (!token) {
      throw new Error('The app page has no access token; sign in first.');
    }
    return { Authorization: `Bearer ${token}` };
  }
}

function apiUrl(): string {
  if (!env.appApiUrl) throw new Error('APP_API_URL is not set.');
  return env.appApiUrl;
}
