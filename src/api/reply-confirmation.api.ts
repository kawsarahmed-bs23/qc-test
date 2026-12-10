import type { APIRequestContext, APIResponse } from '@playwright/test';
import { env } from '@config/env.config';

/** The Driver App's answer to an offer: a message reply with a response code (POST /driver-message/send). */
export class DriverAppReplyApi {
  constructor(
    private readonly request: APIRequestContext,
    private readonly accessToken: string,
  ) {}

  reply(orderAssignmentUuid: string, replyToMessageUuid: string, responseCode: string, messageBody: string): Promise<APIResponse> {
    if (!env.driversApiUrl) throw new Error('DRIVERS_API_URL is not set.');
    return this.request.post(`${env.driversApiUrl}/driver-message/send`, {
      headers: { Authorization: `Bearer ${this.accessToken}`, 'Idempotency-Key': crypto.randomUUID() },
      data: { orderAssignmentUuid, messageBody, replyToMessageUuid, responseCode },
    });
  }
}
