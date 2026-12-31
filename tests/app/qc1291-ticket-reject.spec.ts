import * as fs from 'fs';
import * as path from 'path';
import { randomUUID } from 'crypto';
import { test, expect } from '@fixtures/pageFixtures';
import { env, ROOT_DIR } from '@config/env.config';
import { canSeedLocalDb, canUseDriversDb, canUseIdentityDb, queryDriversDb, querySingleValue } from '@utils/localDb';
import {
  activityRow,
  backdate,
  phoneTicket,
  cleanActivity,
  closeWorld,
  driversTicket,
  driverTicket,
  haul,
  hostNumber,
  hostTicket,
  hostToday,
  newTicketNumber,
  openWorld,
  photo,
  QC1291,
  ticketOnLoad,
  uploadedTickets,
  uploadPhoto,
  type DriverTicket,
  type Load,
  type World,
} from '@utils/qc1291World';
import { DriverTicketSubmitApi } from '@api/ticket-submit.api';
import { HostDriverEventsApi } from '@api/driver-events.api';

const SYNC = { timeout: 30_000, intervals: [500, 1_000, 2_000] };
const TYPED_REASON = 'QC-1291: the typed reason.';

function pushes(token: string): string[] {
  if (!env.expoStubLog || !fs.existsSync(env.expoStubLog)) return [];
  return fs
    .readFileSync(env.expoStubLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap((line) => (JSON.parse(line) as { messages?: { to?: string; title?: string; body?: string }[] }).messages ?? [])
    .filter((message) => message.to === token)
    .map((message) => `${message.title ?? ''} ${message.body ?? ''}`.trim());
}

/** Mail the local sink (scripts/smtp-sink.mjs) has written for an address. */
function mailTo(address: string): number {
  const dir = path.join(ROOT_DIR, 'reports', 'local', 'mail');
  if (!fs.existsSync(dir)) return 0;
  return fs.readdirSync(dir).filter((file) => fs.readFileSync(path.join(dir, file), 'utf8').toLowerCase().includes(address.toLowerCase())).length;
}

/** The new ticket for a load whose ticket was rejected: the Drivers API takes a new photo and Submit, and the host gets it. */
async function uploadAgain(world: World, load: Load, date: string, options: { number?: string } = {}): Promise<DriverTicket> {
  const trip = await world.driver.ticketTrip(load.tripUuid);
  expect(trip.canSubmitTicket, `before the new photo there is nothing to submit: ${JSON.stringify(trip)}`).toBe(false);
  return driverTicket(world, load, date, options);
}

test.describe('Ticket corrections: the Driver before Submit and Reject (QC-1291)', { tag: ['@write', '@regression'] }, () => {
  let world: World;

  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeAll(async ({ playwright }) => {
    test.skip(!canSeedLocalDb() || !canUseDriversDb() || !canUseIdentityDb(), 'needs the local host, DRIVERS and Identity databases');
    test.setTimeout(180_000);
    world = await openWorld(playwright);
  });

  test.beforeEach(() => {
    test.setTimeout(240_000);
    cleanActivity();
  });

  test.afterAll(async () => {
    if (world) await closeWorld(world);
  });

  test('TDRV-01 QC-1291 Driver 1: before Submit a read photo can be replaced, the new figures are shown and the old image stays in storage', async ({
    request,
  }) => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const first = { number: newTicketNumber(), date: assignment.date, quantity: 11 };
    const uuid = await uploadPhoto(world, load, first);
    const before = (await (await world.driver.ticketStatus(load.tripUuid)).json()).data as { canReplace: boolean; imageUrl: string };
    expect(before.canReplace, 'a read, unsubmitted photo can be replaced').toBe(true);

    const second = { number: newTicketNumber(), date: assignment.date, quantity: 22 };
    const replaced = await world.driver.upload(load.tripUuid, photo(second), { ticketUuid: uuid });
    expect(replaced.status(), await replaced.text()).toBe(202);
    await expect.poll(async () => (await world.driver.ticketTrip(load.tripUuid)).ocrTicketNumber, { timeout: 90_000 }).toBe(second.number);
    const after = await world.driver.ticketTrip(load.tripUuid);
    expect([after.ocrTicketNumber, Number(after.ocrTicketQuantity)]).toEqual([second.number, 22]);
    expect((await request.get(before.imageUrl, { ignoreHTTPSErrors: true })).status(), 'the replaced photo is still in storage').toBe(200);
    expect(queryDriversDb(`SELECT COUNT(*) FROM app.Tickets WHERE TripUUID = '${load.tripUuid}'`)).toBe('1');
    expect(hostNumber(`SELECT COUNT(*) FROM app.Tickets WHERE TicketUUID = '${uuid}'`), 'the host has nothing before Submit').toBe(0);
  });

  test('TDRV-02 QC-1291 Driver 2: the Drivers API has no route that deletes a ticket', async ({ request }) => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const uuid = await uploadPhoto(world, load, { number: newTicketNumber(), date: assignment.date, quantity: 11 });
    const headers = { Authorization: `Bearer ${world.driverToken}` };
    for (const route of [`driver-trip-ticket/${load.tripUuid}`, `driver-trip-ticket/upload/${load.tripUuid}`, `driver-trip-ticket/${uuid}`]) {
      const answer = await request.delete(`${env.driversApiUrl}/${route}`, { headers, ignoreHTTPSErrors: true });
      expect([404, 405], `DELETE ${route}`).toContain(answer.status());
    }
    expect(queryDriversDb(`SELECT COUNT(*) FROM app.Tickets WHERE TicketUUID = '${uuid}' AND Active = 1`)).toBe('1');
  });

  test('TDRV-04 QC-1291 Driver 4: two phones on one login replace the photo, the last replace wins on both', async ({ request }) => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const phoneB = new DriverTicketSubmitApi(request, world.driverToken);
    const uuid = await uploadPhoto(world, load, { number: newTicketNumber(), date: assignment.date, quantity: 11 });
    const fromA = { number: newTicketNumber(), date: assignment.date, quantity: 12 };
    const fromB = { number: newTicketNumber(), date: assignment.date, quantity: 13 };

    for (const [phone, read, deviceId] of [
      [world.driver, fromA, 'qc1291-phone-a'],
      [phoneB, fromB, 'qc1291-phone-b'],
    ] as const) {
      const answer = await phone.upload(load.tripUuid, photo(read), { ticketUuid: uuid, deviceId });
      expect(answer.status(), await answer.text()).toBe(202);
      await expect.poll(async () => (await phone.ticketTrip(load.tripUuid)).ocrTicketNumber, { timeout: 90_000 }).toBe(read.number);
    }

    for (const phone of [world.driver, phoneB]) expect((await phone.ticketTrip(load.tripUuid)).ocrTicketNumber).toBe(fromB.number);
  });

  test('TREJ-01 QC-1291 Reject 1: Dispatch rejects with each reason; the Driver gets a push and "Rejected: {reason}"', async () => {
    const token = `ExponentPushToken[qc1291-${randomUUID()}]`;
    const registered = await world.driverSync.registerDevice({ token, platform: 'android', deviceId: 'qc1291-push', language: 'en' });
    expect(registered.status(), await registered.text()).toBeLessThan(300);

    const reasons = (await world.admin.rejectReasons()).data!;
    expect(reasons.map((r) => r.code)).toEqual(['cannot-read', 'wrong-load', 'wrong-truck', 'duplicate', 'not-scale-ticket', 'not-payable', 'other']);
    const assignment = await haul(world, reasons.length);

    for (const [index, reason] of reasons.entries()) {
      await test.step(reason.code, async () => {
        const load = assignment.loads[index];
        const ticket = await driverTicket(world, load, assignment.date);
        const text = (reason as { text?: string }).text || TYPED_REASON;
        const answer = await world.admin.dispatchReject(ticket.id, reason.code, text);
        expect(answer.status, answer.text).toBe(200);
        expect([answer.data!.outcome, answer.data!.clearedTripId]).toEqual(['rejected', load.tripId]);

        await expect.poll(() => driversTicket(ticket.uuid).reason, { message: 'DRIVERS has the reason', ...SYNC }).toBe(text);
        expect(driversTicket(ticket.uuid).decision.toLowerCase()).toContain('reject');
        await expect.poll(async () => (await phoneTicket(world, ticket.uuid)).rejectedReason, { message: 'the phone is given the reason', ...SYNC }).toBe(text);
        expect((await phoneTicket(world, ticket.uuid)).isRejected).toBe(true);
        expect(ticketOnLoad(load.tripId)).toBe(0);
        // Push:ShowContent is off (the default), so the push names the event and not the reason.
        await expect
          .poll(() => pushes(token).filter((p) => p.startsWith('Ticket rejected')).length, {
            message: `push for ${reason.code}: ${pushes(token).join(' // ')}`,
            ...SYNC,
          })
          .toBeGreaterThan(index);
      });
    }
  });

  test('TREJ-12 QC-1291: Reject needs a reason of at most 1000 characters, and a rejected ticket cannot be rejected twice', async () => {
    const assignment = await haul(world, 1);
    const ticket = await driverTicket(world, assignment.loads[0], assignment.date);
    const empty = await world.admin.reject(ticket.id, 'other', '   ');
    expect([empty.status, empty.text]).toEqual([400, expect.stringContaining('Enter a reason for rejecting this ticket.')]);
    const long = await world.admin.reject(ticket.id, 'other', 'x'.repeat(1001));
    expect([long.status, long.text]).toEqual([400, expect.stringContaining('The reason must be 1000 characters or fewer.')]);
    const noCode = await world.admin.reject(ticket.id, '', 'why');
    expect([noCode.status, noCode.text]).toEqual([400, expect.stringContaining('Choose a reason for rejecting this ticket.')]);
    expect((await world.admin.reject(ticket.id, 'other', 'why')).status).toBe(200);
    const twice = await world.admin.reject(ticket.id, 'other', 'why');
    expect([twice.status, twice.text]).toEqual([400, expect.stringContaining('Ticket already rejected or removed.')]);
  });

  test('TREJ-02 QC-1291 Reject 2 and 3: the load reopens, a new ticket with the same number and date is accepted, both stay listed and no DUPLICATE is raised', async () => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const first = await driverTicket(world, load, assignment.date);
    expect((await world.admin.dispatchReject(first.id, 'cannot-read', 'Photo cannot be read. Please retake.')).status).toBe(200);
    await expect.poll(() => driversTicket(first.uuid).decision, SYNC).not.toBe('');

    const second = await uploadAgain(world, load, assignment.date, { number: first.number });
    expect(second.id).not.toBe(first.id);
    expect(ticketOnLoad(load.tripId)).toBe(second.id);
    expect(hostTicket(first.id).split('|')[0], 'the rejected ticket is kept, inactive').toBe('0');
    expect(queryDriversDb(`SELECT COUNT(*) FROM app.Tickets WHERE TripUUID = '${load.tripUuid}'`), 'both stay in DRIVERS').toBe('2');

    const details = (await world.admin.details(second.id)).data as { isDuplicate: boolean; isFlagged: boolean; flagNote: string | null };
    expect([details.isDuplicate, details.isFlagged, details.flagNote]).toEqual([false, false, null]);
  });

  test('TREJ-04 QC-1291 Reject 4: after the host changed the figures the ticket can be rejected and keeps the host figures', async () => {
    const assignment = await haul(world, 1);
    const ticket = await driverTicket(world, assignment.loads[0], assignment.date);
    const corrected = newTicketNumber();
    const saved = await world.admin.form('ticket/update', {
      TicketId: String(ticket.id),
      TicketNumber: corrected,
      JobCode: `JOB${String(world.jobId).padStart(4, '0')}`,
      TicketDate: assignment.date,
      TicketQuantity: '33.75',
    });
    expect(saved.status, saved.text).toBe(200);
    expect((await world.admin.dispatchReject(ticket.id, 'other', TYPED_REASON)).status).toBe(200);
    const [active, , number, quantity] = hostTicket(ticket.id).split('|');
    expect([active, number, quantity]).toEqual(['0', corrected, '33.75']);
  });

  test('TREJ-05 QC-1291 Reject 5: a ticket from last week, and one on a canceled assignment, can still be uploaded again', async ({ request }) => {
    await test.step('last week', async () => {
      const assignment = await haul(world, 1);
      const ticket = await driverTicket(world, assignment.loads[0], hostToday(-7));
      backdate(assignment, 7);
      expect((await world.admin.dispatchReject(ticket.id, 'cannot-read', 'Photo cannot be read. Please retake.')).status).toBe(200);
      await expect.poll(() => driversTicket(ticket.uuid).decision, SYNC).not.toBe('');
      const again = await uploadAgain(world, assignment.loads[0], assignment.date);
      expect(ticketOnLoad(assignment.loads[0].tripId)).toBe(again.id);
    });

    await test.step('canceled assignment', async () => {
      cleanActivity();
      const assignment = await haul(world, 1);
      const ticket = await driverTicket(world, assignment.loads[0], assignment.date);
      const events = new HostDriverEventsApi(request);
      expect(await events.signIn(env.appAdmin!.email, env.appAdmin!.password)).toBe(200);
      const canceled = await events.setStatus(assignment.id, 'Canceled', 'QC-1291');
      expect(canceled.status(), await canceled.text()).toBeLessThan(300);
      await expect.poll(() => queryDriversDb(`SELECT Status FROM app.OrderAssignments WHERE OrderAssignmentUUID = '${assignment.uuid}'`), SYNC).toBe('8');
      expect((await world.admin.dispatchReject(ticket.id, 'cannot-read', 'Photo cannot be read. Please retake.')).status).toBe(200);
      await expect.poll(() => driversTicket(ticket.uuid).decision, SYNC).not.toBe('');
      const again = await uploadAgain(world, assignment.loads[0], assignment.date);
      expect(ticketOnLoad(assignment.loads[0].tripId)).toBe(again.id);
    });
  });

  for (const document of ['Invoice', 'Bill'] as const) {
    test(`TREJ-06 QC-1291 Reject 6 (unlocked ${document}): Reject, Move and Detach are all refused`, async () => {
      // A day no other ticket of the copied data is on, so Create Invoice picks up only this one.
      const date = hostToday(-9);
      const assignment = await haul(world, 2);
      const [load, spare] = assignment.loads;
      const ticket = await driverTicket(world, load, date);
      const made =
        document === 'Invoice' ? await world.admin.createInvoice(world.jobId, [date]) : await world.admin.createBill(world.vendorId, [world.truckId]);
      expect(made.status, made.text).toBe(201);
      const table = document === 'Invoice' ? 'app.InvoiceRows' : 'app.BillRows';
      expect(hostNumber(`SELECT COUNT(*) FROM ${table} WHERE TicketID_FK = ${ticket.id}`), `the ticket is on the ${document}`).toBeGreaterThan(0);

      const message = `Ticket ${ticket.number} is on ${document === 'Invoice' ? 'an invoice' : 'a bill'}. Take it off the document first.`;
      for (const [action, answer] of [
        ['Dispatch Reject', await world.admin.dispatchReject(ticket.id, 'other', 'why')],
        ['Reject', await world.admin.reject(ticket.id, 'other', 'why')],
        ['Move', await world.admin.move(ticket.id, spare.tripId)],
        ['Detach', await world.admin.detach(load.tripId)],
      ] as const) {
        expect.soft([answer.status, answer.text], action).toEqual([400, expect.stringContaining(message)]);
      }
      expect(ticketOnLoad(load.tripId)).toBe(ticket.id);
      expect(hostTicket(ticket.id).split('|')[0]).toBe('1');
    });
  }

  test('TREJ-07 QC-1291 Reject 7: a Driver App ticket in a closed batch is rejected with no batch error and the old batch stays closed', async () => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const first = await driverTicket(world, load, assignment.date);
    const batch = hostTicket(first.id).split('|')[4];
    const status = () => querySingleValue(`SELECT CONCAT(TicketBatchStatusID_FK, '|', Active) FROM app.TicketBatches WHERE TicketBatchID = ${batch}`);
    await expect.poll(status, { message: 'the Driver App batch is closed', ...SYNC }).toBe('110|1');

    const answer = await world.admin.dispatchReject(first.id, 'cannot-read', 'Photo cannot be read. Please retake.');
    expect(answer.status, answer.text).toBe(200);
    await expect.poll(() => driversTicket(first.uuid).decision, SYNC).not.toBe('');
    const second = await uploadAgain(world, load, assignment.date);
    expect(hostTicket(second.id).split('|')[4], 'the new ticket is in another batch').not.toBe(batch);
    expect(status()?.split('|')[0], 'the old batch is not reopened').toBe('110');
  });

  test('TREJ-08 QC-1291 Reject 8: removing an Internally Uploaded ticket leaves the batch header to balance', async () => {
    const { id: batchId, tickets } = await uploadedTickets(world, 'internal', 2, { expectedCount: 3 });
    const status = () => hostNumber(`SELECT TicketBatchStatusID_FK FROM app.TicketBatches WHERE TicketBatchID = ${batchId}`);
    expect(status(), 'two of three tickets: the batch is open').not.toBe(110);

    const removed = await world.billing.reject(tickets[0].id, 'other', 'QC-1291 removed');
    expect(removed.status, removed.text).toBe(200);
    expect(removed.data!.outcome).toBe('removed');
    expect(status(), 'one of three: still open').not.toBe(110);
    expect(hostNumber(`SELECT ExpectedTicketCount FROM app.TicketBatches WHERE TicketBatchID = ${batchId}`), 'the header is not rewritten').toBe(3);
    const check = await world.billing.get(`ticket-batch/${batchId}/close-check`);
    const close = await world.billing.post(`ticket-batch/${batchId}/close`, { confirmFlagged: true });
    expect(close.status, `close-check: ${check.text.slice(0, 600)}; close: ${close.text.slice(0, 600)}`).toBe(400);
  });

  test('TREJ-09 QC-1291 Reject 9: a rejected ticket is not offered to Create Invoice or Create Bill and keeps number, date and quantity', async () => {
    const date = hostToday(-9);
    const assignment = await haul(world, 1);
    const ticket = await driverTicket(world, assignment.loads[0], date);
    expect((await world.admin.dispatchReject(ticket.id, 'not-payable', TYPED_REASON)).status).toBe(200);

    const invoice = await world.admin.createInvoice(world.jobId, [date]);
    const bill = await world.admin.createBill(world.vendorId, [world.truckId]);
    for (const table of ['app.InvoiceRows', 'app.BillRows']) {
      expect(
        hostNumber(`SELECT COUNT(*) FROM ${table} WHERE TicketID_FK = ${ticket.id}`),
        `${table}: ${invoice.text.slice(0, 200)} ${bill.text.slice(0, 200)}`,
      ).toBe(0);
    }
    expect((await world.admin.billCandidates()).text).not.toContain(`E2E QC-1291 Truck`);
    expect(hostTicket(ticket.id).split('|').slice(2, 4)).toEqual([ticket.number, ticket.quantity.toFixed(2)]);
    expect(querySingleValue(`SELECT CONVERT(varchar(10), TicketDate, 23) FROM app.Tickets WHERE TicketID = ${ticket.id}`)).toBe(date);
  });

  test('TREJ-10 QC-1291 Reject 10: the Dispatch route refuses Vendor and Internally Uploaded tickets; Billing can reject every ticket', async () => {
    const assignment = await haul(world, 1);
    const driver = await driverTicket(world, assignment.loads[0], assignment.date);
    const vendor = (await uploadedTickets(world, 'vendor')).tickets[0];
    const internal = (await uploadedTickets(world, 'internal')).tickets[0];

    for (const ticket of [vendor, internal]) {
      const refused = await world.admin.dispatchReject(ticket.id, 'other', 'why');
      expect([refused.status, refused.text]).toEqual([400, expect.stringContaining('Only Driver App tickets can be rejected from Dispatch.')]);
      expect(hostTicket(ticket.id).split('|')[0]).toBe('1');
    }

    const outcomes: string[] = [];
    for (const ticket of [driver, vendor, internal]) {
      const answer = await world.billing.reject(ticket.id, 'other', TYPED_REASON);
      expect(answer.status, answer.text).toBe(200);
      outcomes.push(answer.data!.outcome);
    }
    expect(outcomes).toEqual(['rejected', 'rejected', 'removed']);
  });

  test('TREJ-11 QC-1291 Reject 11: the Vendor Portal shows the reason on a Vendor Uploaded and on a Driver App ticket, and no email is sent', async ({
    browser,
    ticketCorrectionsPage,
  }) => {
    const assignment = await haul(world, 1);
    const driver = await driverTicket(world, assignment.loads[0], assignment.date);
    const vendor = (await uploadedTickets(world, 'vendor')).tickets[0];
    const mail = mailTo(QC1291.vendorEmail) + mailTo(QC1291.driverEmail);
    const reasons = [
      [driver, 'QC-1291 driver app reason'],
      [vendor, 'QC-1291 vendor upload reason'],
    ] as const;
    for (const [ticket, reason] of reasons) expect((await world.admin.reject(ticket.id, 'other', reason)).status).toBe(200);

    const found = await world.vendor.post('vendor/ticket-search', {
      searchFlaggedOnly: false,
      searchIncludeRejected: true,
      pageNumber: 1,
      pageSize: 100,
      start: 0,
      length: 100,
    });
    for (const [ticket, reason] of reasons) {
      expect.soft(found.text, 'the Vendor Portal list').toContain(ticket.number);
      const details = await world.vendor.get(`vendor/ticket-details/${ticket.id}`);
      expect.soft(details.text, `vendor/ticket-details ${details.status}`).toContain(`Rejected: ${reason}`);
    }

    await ticketCorrectionsPage.expectVendorPortalShows(
      browser,
      { email: QC1291.vendorEmail, password: env.appAdmin!.password },
      reasons.map(([ticket, reason]) => ({ ticketId: ticket.id, text: `Rejected: ${reason}` })),
    );

    await new Promise((resolve) => setTimeout(resolve, 3_000));
    expect(mailTo(QC1291.vendorEmail) + mailTo(QC1291.driverEmail), 'no email to the Vendor or the Driver').toBe(mail);
  });

  test('TREJ-13 QC-1291 Reject on screen: Ticket Activity rejects a load ticket with a reason and the load shows Missing', async ({
    ticketCorrectionsPage,
  }) => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const ticket = await driverTicket(world, load, assignment.date);
    await ticketCorrectionsPage.signIn(env.appAdmin!);
    await ticketCorrectionsPage.openTruck(assignment.date, 'E2E QC-1291 Truck');
    await ticketCorrectionsPage.reject(load.sequence, 'Cannot read it');
    await expect(ticketCorrectionsPage.load(load.sequence)).toContainText('Missing');
    await expect.poll(() => hostTicket(ticket.id).split('|')[0], SYNC).toBe('0');
    expect((await activityRow(world, assignment.date)).missingTickets).toBe(1);
  });
});
