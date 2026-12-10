import { randomUUID } from 'crypto';
import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { canSeedLocalDb, canUseDriversDb, canUseIdentityDb, queryDriversDb } from '@utils/localDb';
import { PasswordGrantApi } from '@api/password-grant.api';
import { DriverSyncApi } from '@api/driver-sync.api';
import { DriversMirrorApi } from '@api/drivers-mirror.api';
import { DriverAppReplyApi } from '@api/reply-confirmation.api';
import { HostDriversMode } from '@api/sms-routing.api';
import { ReplyLinkApi, smsStaysLocal } from '@pages/reply-links.page';
import { ASSIGNMENT_STATUS } from '@pages/message-link.page';
import { driversLog } from '@pages/sms-routing.page';
import {
  DRIVERS_SMS_FROM,
  LINKED_EMAIL,
  LINKED_PHONE,
  PLAIN_PHONE,
  confirmationRowsOf,
  driversAnswerCode,
  driversAssignmentStatus,
  driversHostRow,
  driversHostUuid,
  hostAssignmentStatus,
  hostMessageWatermark,
  loggedTextsFrom,
  outboundSystemTextsToPhone,
  removeConfirmationRows,
  seedConfirmationRows,
  seedLinkedDriversRows,
  setDriversHostRow,
  type ConfirmationSeed,
  type DriversHostRow,
  type Slot,
} from '@pages/reply-confirmation.page';

const DRIVERS_PENDING = 1;
const DRIVERS_ACCEPTED = 2;
const DRIVERS_REJECTED = 3;
const HOST_PENDING = ASSIGNMENT_STATUS.Pending;
// The Drivers API texted a web answer's confirmation after saving it, so wait this long before checking none was sent.
const NO_TEXT_SETTLE_MS = 5_000;

/**
 * QC-1213 (D133, reverses D88 / QC-937): a button answer gets no reply confirmation text on any route. The answer is still
 * recorded. app.Hosts.ReplyConfirmation is left in DRIVERS unused; it is set to 1 here so a Drivers API that still read it
 * would text.
 */
test.describe('No reply confirmation text after a button answer (QC-1213, D133)', { tag: ['@write', '@regression'] }, () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  test.skip(
    env.name !== 'local' || !canSeedLocalDb() || !canUseDriversDb() || !canUseIdentityDb(),
    'Needs the local host, DRIVERS and Identity databases to seed drivers and read the stored texts.',
  );
  test.skip(
    !env.appApiUrl || !env.driversApiUrl || !env.admin,
    'Needs APP_API_URL, DRIVERS_API_URL and ADMIN_EMAIL / ADMIN_PASSWORD (the throwaway driver copies that password).',
  );
  test.skip(!driversLog.available, 'Needs DRIVERS_API_LOG: the Drivers API logs the text it would send, because Twilio is blank locally.');
  test.skip(
    canSeedLocalDb() && !smsStaysLocal(),
    'Twilio FromPhoneNumber is set and Twilio:ApiBaseAddress is not a local stub, so an SMS would really go out.',
  );

  let seed: ConfirmationSeed;
  let s: Record<string, Slot>;
  let hostUuid: string;
  let watermark: number;
  let originalHostRow: DriversHostRow;
  let hostRequest: APIRequestContext;
  let links: ReplyLinkApi;
  let sync: DriverSyncApi;
  let mirror: DriversMirrorApi;
  let appReply: DriverAppReplyApi;
  let linkedModeOn = false;

  test.beforeAll(async ({ playwright }) => {
    test.setTimeout(180_000);
    hostUuid = driversHostUuid();
    originalHostRow = driversHostRow(hostUuid);
    watermark = hostMessageWatermark();
    hostRequest = await playwright.request.newContext({ ignoreHTTPSErrors: env.ignoreHttpsErrors });
    linkedModeOn = new HostDriversMode(hostRequest).current() === 'On';

    seed = seedConfirmationRows([
      { slot: 'accept', who: 'plain' },
      { slot: 'decline', who: 'plain' },
      { slot: 'webacc', who: 'linked' },
      { slot: 'appacc', who: 'linked' },
      { slot: 'appdec', who: 'linked' },
      { slot: 'appbtn', who: 'linked' },
    ]);
    s = seed.slots;
    seedLinkedDriversRows(seed, hostUuid, env.admin!.email);
    setDriversHostRow(hostUuid, { smsFromNumber: DRIVERS_SMS_FROM, replyConfirmation: 1 });

    const token = await new PasswordGrantApi(hostRequest).passwordGrant(LINKED_EMAIL, env.admin!.password);
    expect(token.status, `password grant: ${token.body.error ?? ''} ${token.body.error_description ?? ''}`).toBe(200);
    const appRequest = await playwright.request.newContext({ ignoreHTTPSErrors: env.ignoreHttpsErrors });
    sync = new DriverSyncApi(appRequest, token.body.access_token!);
    mirror = new DriversMirrorApi(appRequest, token.body.access_token!);
    appReply = new DriverAppReplyApi(appRequest, token.body.access_token!);
  });

  test.beforeEach(async () => {
    links = await ReplyLinkApi.open();
  });

  test.afterEach(async () => {
    await links?.close();
  });

  test.afterAll(async () => {
    try {
      if (originalHostRow) setDriversHostRow(hostUuid, originalHostRow);
    } finally {
      if (seed) removeConfirmationRows(seed.linkedId);
      await hostRequest?.dispose();
    }
  });

  test('REPCONF-01 Accept on the web reply page of a driver the host texts itself is recorded and the host sends no confirmation text', async () => {
    const answer = await links.reply(s.accept.code, { option: 'accept' });
    expect(answer.status, answer.text).toBe(200);

    await expect.poll(() => hostAssignmentStatus(s.accept.assignmentId), { message: 'the answer is recorded', timeout: 30_000 }).not.toBe(HOST_PENDING);
    expect(confirmationRowsOf(s.accept.messageId)).toHaveLength(0);
  });

  test('REPCONF-02 Decline on the web reply page sends no confirmation text either', async () => {
    const answer = await links.reply(s.decline.code, { option: 'cant' });
    expect(answer.status, answer.text).toBe(200);

    expect(confirmationRowsOf(s.decline.messageId)).toHaveLength(0);
    expect(outboundSystemTextsToPhone(PLAIN_PHONE, watermark), 'no System text went to the plain driver').toBe(0);
  });

  test('REPCONF-03 a web answer of a driver linked to the Drivers API reaches DRIVERS and neither side texts', async () => {
    test.skip(!linkedModeOn, 'Drivers:Mode is not On on this host, so the driver is not linked.');
    const mark = driversLog.mark();

    const answer = await links.reply(s.webacc.code, { option: 'accept' });
    expect(answer.status, answer.text).toBe(200);

    await expect.poll(() => driversAnswerCode(s.webacc.messageUuid), { message: 'MessageAnswered reaches DRIVERS', timeout: 30_000 }).toBe('accept');
    await new Promise((resolve) => setTimeout(resolve, NO_TEXT_SETTLE_MS));
    expect(loggedTextsFrom(mark, DRIVERS_SMS_FROM)).toHaveLength(0);
    expect(confirmationRowsOf(s.webacc.messageId)).toHaveLength(0);
    expect(outboundSystemTextsToPhone(LINKED_PHONE, watermark)).toBe(0);
  });

  test('REPCONF-04 Accept in the Driver App is recorded on both sides and sends no text', async () => {
    test.skip(!linkedModeOn, 'Drivers:Mode is not On on this host, so the driver is not linked.');
    expect(driversAssignmentStatus(s.appacc.assignmentUuid)).toBe(DRIVERS_PENDING);
    const mark = driversLog.mark();

    const accepted = await sync.accept(s.appacc.assignmentUuid, randomUUID());
    expect(accepted.status(), await accepted.text()).toBe(202);

    expect(driversAssignmentStatus(s.appacc.assignmentUuid)).toBe(DRIVERS_ACCEPTED);
    await expect.poll(() => hostAssignmentStatus(s.appacc.assignmentId), { message: 'JobAccepted reaches the host', timeout: 30_000 }).not.toBe(HOST_PENDING);
    expect(loggedTextsFrom(mark, DRIVERS_SMS_FROM)).toHaveLength(0);
    expect(confirmationRowsOf(s.appacc.messageId)).toHaveLength(0);
  });

  test('REPCONF-05 Decline in the Driver App is recorded and sends no text', async () => {
    test.skip(!linkedModeOn, 'Drivers:Mode is not On on this host, so the driver is not linked.');
    const mark = driversLog.mark();

    const declined = await mirror.reject(s.appdec.assignmentUuid, 'E2E-QC937-RC declined');
    expect(declined.status(), await declined.text()).toBe(202);

    expect(driversAssignmentStatus(s.appdec.assignmentUuid)).toBe(DRIVERS_REJECTED);
    await expect.poll(() => hostAssignmentStatus(s.appdec.assignmentId), { message: 'JobDeclined reaches the host', timeout: 30_000 }).not.toBe(HOST_PENDING);
    expect(loggedTextsFrom(mark, DRIVERS_SMS_FROM)).toHaveLength(0);
    expect(confirmationRowsOf(s.appdec.messageId)).toHaveLength(0);
  });

  test('REPCONF-06 a Driver App reply with a button response code is stored and sends no text', async () => {
    test.skip(!linkedModeOn, 'Drivers:Mode is not On on this host, so the driver is not linked.');
    const mark = driversLog.mark();

    const replied = await appReply.reply(s.appbtn.assignmentUuid, s.appbtn.messageUuid, 'accept', 'Accept');
    expect(replied.status(), await replied.text()).toBe(202);

    expect(
      queryDriversDb(`SELECT COUNT(*) FROM app.Messages WHERE ReplyToMessageUUID = '${s.appbtn.messageUuid}' AND IsFromDispatch = 0`),
      'the Drivers API stored the reply',
    ).toBe('1');
    expect(loggedTextsFrom(mark, DRIVERS_SMS_FROM)).toHaveLength(0);
    expect(confirmationRowsOf(s.appbtn.messageId)).toHaveLength(0);
  });
});
