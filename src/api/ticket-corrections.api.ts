import type { APIRequestContext, APIResponse } from '@playwright/test';
import { env } from '@config/env.config';
import type { TicketFile } from '@api/driver-sync.api';

export interface TicketAnswer<T = unknown> {
  status: number;
  data: T | null;
  text: string;
}

export interface RejectReason {
  code: string;
  label: string;
  requiresText?: boolean;
}

export interface RejectResult {
  ticketId: number;
  ticketNumber: string;
  outcome: 'rejected' | 'removed';
  clearedTripId: number | null;
  clearedTripSequence: number | null;
  message: string;
}

export interface MoveTargets {
  ticketId: number;
  fromTripId: number;
  fromTripSequence: number;
  targets: { tripId: number; tripSequence: number; orderAssignmentId: number; jobId: number }[];
}

/**
 * QC-1291: the host API's ticket correction routes (reject, move, attach, detach, D141) and the routes around them (Ticket
 * Activity, ticket upload and review by the office and the Vendor Portal, invoice, bill, batch close, report run), signed
 * in through the host's own api/account/login.
 */
export class HostTicketsApi {
  private accessToken = '';

  constructor(private readonly request: APIRequestContext) {}

  async signIn(email: string, password: string): Promise<number> {
    const response = await this.request.post(`${hostUrl()}/api/account/login`, { data: { email, password }, ignoreHTTPSErrors: env.ignoreHttpsErrors });
    if (response.status() === 200) this.accessToken = (await response.json()).data.accessToken as string;
    return response.status();
  }

  get token(): string {
    return this.accessToken;
  }

  get<T = unknown>(path: string, params?: Record<string, string | number>): Promise<TicketAnswer<T>> {
    return read<T>(this.request.get(`${hostUrl()}/api/${path}`, { headers: this.headers(), params, ignoreHTTPSErrors: env.ignoreHttpsErrors }));
  }

  post<T = unknown>(path: string, data?: unknown): Promise<TicketAnswer<T>> {
    return read<T>(this.request.post(`${hostUrl()}/api/${path}`, { headers: this.headers(), data: data ?? {}, ignoreHTTPSErrors: env.ignoreHttpsErrors }));
  }

  form<T = unknown>(path: string, multipart: Record<string, string | TicketFile>): Promise<TicketAnswer<T>> {
    return read<T>(
      this.request.post(`${hostUrl()}/api/${path}`, { headers: this.headers(), multipart, timeout: 90_000, ignoreHTTPSErrors: env.ignoreHttpsErrors }),
    );
  }

  /** The server-sent events of process-batch, read to the end. */
  stream(path: string): Promise<TicketAnswer> {
    return read(this.request.get(`${hostUrl()}/api/${path}`, { headers: this.headers(), timeout: 120_000, ignoreHTTPSErrors: env.ignoreHttpsErrors }));
  }

  rejectReasons(): Promise<TicketAnswer<RejectReason[]>> {
    return this.get<RejectReason[]>('ticket/reject-reasons');
  }

  /** Tickets > any source. */
  reject(ticketId: number, reasonCode: string, reason: string): Promise<TicketAnswer<RejectResult>> {
    return this.post<RejectResult>(`ticket/reject/${ticketId}`, { ticketId, reasonCode, reason });
  }

  /** Dispatch > Ticket Activity: Driver App tickets only. */
  dispatchReject(ticketId: number, reasonCode: string, reason: string): Promise<TicketAnswer<RejectResult>> {
    return this.post<RejectResult>('dispatch/trip-ticket/reject', { ticketId, reasonCode, reason });
  }

  removeDuplicate(ticketId: number): Promise<TicketAnswer> {
    return this.post(`ticket/remove-duplicate-ticket/${ticketId}`);
  }

  moveTargets(ticketId: number): Promise<TicketAnswer<MoveTargets>> {
    return this.get<MoveTargets>('dispatch/trip-ticket/move-targets', { ticketId });
  }

  move(ticketId: number, tripId: number): Promise<TicketAnswer> {
    return this.post('dispatch/trip-ticket/move', { ticketId, tripId });
  }

  attach(tripId: number, ticketId: number): Promise<TicketAnswer> {
    return this.post('dispatch/trip-ticket/link', { tripId, ticketId });
  }

  detach(tripId: number): Promise<TicketAnswer> {
    return this.post('dispatch/trip-ticket/unlink', { tripId });
  }

  candidates(tripId: number): Promise<TicketAnswer> {
    return this.get('dispatch/trip-ticket/candidates', { tripId });
  }

  ticketActivity(date: string): Promise<TicketAnswer> {
    return this.get('dispatch/tickets', { date });
  }

  details(ticketId: number): Promise<TicketAnswer> {
    return this.get(`ticket/details/${ticketId}`);
  }

  createInvoice(jobId: number, ticketDates: string[]): Promise<TicketAnswer> {
    return this.post('invoice/create', { jobId, ticketDates });
  }

  invoiceCandidates(): Promise<TicketAnswer> {
    return this.get('invoice/create');
  }

  createBill(vendorId: number, truckIds: number[]): Promise<TicketAnswer> {
    return this.post('bill/create', { vendorId, truckIds });
  }

  billCandidates(): Promise<TicketAnswer> {
    return this.get('bill/create');
  }

  runTicketsReport(from: string, to: string): Promise<TicketAnswer> {
    return this.post('report-definitions/run', {
      definition: { reportOn: 'Tickets', datesBy: 'TicketDate', dateRange: 'Custom', from, to, fields: ['TicketNumber', 'Quantity'], filters: [] },
      start: 0,
      length: 500,
    });
  }

  private headers(): Record<string, string> {
    return { Authorization: `Bearer ${this.accessToken}` };
  }
}

async function read<T>(pending: Promise<APIResponse>): Promise<TicketAnswer<T>> {
  const response = await pending;
  const text = await response.text();
  let data: T | null = null;
  try {
    const parsed = JSON.parse(text) as { data?: T };
    data = parsed?.data ?? (parsed as unknown as T) ?? null;
  } catch {
    data = null;
  }
  return { status: response.status(), data, text };
}

function hostUrl(): string {
  if (!env.appApiUrl) throw new Error('APP_API_URL is not set.');
  return env.appApiUrl;
}
