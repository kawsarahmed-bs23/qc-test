// QC-998: Host edits the Driver must see now reach DRIVERS by message. An order save sends JobChanged (truck type), an
// assignment edit sends JobChanged with the assignment date and loads, a dispatcher status change sends
// AssignmentStatusChanged, a Host edit of a Driver's submitted ticket sends TicketAdjusted (the Host's figures, kept beside
// the Driver's own values), removing it as a duplicate sends TicketRejected (the row stays, DH20), and with Drivers:Mode
// Off nothing is sent. Locking or unlocking a Bill or an Invoice that holds a Driver ticket sends TicketAdjusted with
// BillingLocked, the overnight sweep sends AssignmentStatusChanged, and a late offline Begin Haul on a No show assignment
// completes it on both sides without the Host echoing the status back. Local only: it reuses the QC-933 throwaway Host and
// Driver (@utils/changeProposalsWorld) and adds a throwaway order copied from order 26 (seed/host-qc998.*.sql) and a
// throwaway Bill and Invoice (seed/host-qc998-documents.apply.sql). Locking needs DocumentArchive on the host API and the
// sweep case needs the host's Hangfire dashboard (Redis); each case skips without them.
import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { APIRequestContext } from '@playwright/test';
import { test, expect } from '@fixtures/pageFixtures';
import { env, TEST_DATA_DIR } from '@config/env.config';
import { isDriversApiReachable } from '@api/password-grant.api';
import { ChangeProposalsApi } from '@api/change-proposals.api';
import { HostAssignmentsApi, type AssignmentSave } from '@api/host-assignments.api';
import { HostDriverEventsApi } from '@api/driver-events.api';
import { HostChangeSyncApi, HostHangfireDashboard } from '@api/host-change-sync.api';
import { DriverTicketSubmitApi } from '@api/ticket-submit.api';
import { HostDriversMode } from '@api/sms-routing.api';
import { runSeedScript } from '@utils/localDb';
import {
  ADMIN_EMAIL,
  canRunWorld,
  driversValue,
  hostToday,
  hostValue,
  localHostUuid,
  queuesDrained,
  removeWorld,
  restoreDriversMode,
  seedWorld,
  waitForHostToSeeOrganisations,
  waitForQueues,
  type World,
} from '@utils/changeProposalsWorld';

const MARKER = 'e2e-qc998';
const SOURCE_ORDER_ID = 26;
const QUEUE = { timeout: 45_000, intervals: [500, 1_000, 2_000] };
const OCR = { timeout: 90_000, intervals: [2_000, 5_000] };
const TICKET_JPEG = path.join(TEST_DATA_DIR, 'qc803', 'logo-solid.jpg');
const STATUS = { pending: 1, accepted: 2, rejected: 3, running: 4, complete: 5, noAnswer: 6, noShow: 7 } as const;
const SWEEP_JOB = 'dispatch-assignment-sweep';
const STORAGE_MISSING = /Document storage is not configured/;

interface Load {
  id: number;
  uuid: string;
  tripUuid: string;
  ticketUuid: string;
  ticketNumber: string;
  hostTicketId: number;
}

function addDays(date: string, days: number): string {
  const day = new Date(`${date}T12:00:00Z`);
  day.setUTCDate(day.getUTCDate() + days);
  return day.toISOString().slice(0, 10);
}

function hostNumber(query: string): number {
  return Number(hostValue(query) ?? '0');
}

function driversNumber(query: string): number {
  return Number(driversValue(query) ?? '0');
}

function assignmentUuid(id: number): string {
  return hostValue(`SELECT LOWER(CONVERT(nvarchar(36), OrderAssignmentUUID)) FROM app.OrderAssignments WHERE OrderAssignmentID = ${id}`) ?? '';
}

function driversAssignment(uuid: string, columns: string): string | null {
  return driversValue(`SELECT CONCAT_WS('|', ${columns}, NULL) FROM app.OrderAssignments WHERE OrderAssignmentUUID = '${uuid}'`);
}

function driversTicket(uuid: string, columns: string): string | null {
  return driversValue(`SELECT CONCAT_WS('|', ${columns}, NULL) FROM app.Tickets WHERE TicketUUID = '${uuid}'`);
}

function batchMark(): number {
  return hostNumber(`SELECT ISNULL(MAX(TicketBatchID), 0) FROM app.TicketBatches`);
}

function otherStaleAssignments(): number {
  return hostNumber(
    `DECLARE @Today date = '${hostToday()}';
     SELECT COUNT(*) FROM app.OrderAssignments a JOIN app.Orders o ON o.OrderID = a.OrderID_FK JOIN app.Jobs j ON j.JobID = o.JobID_FK
     WHERE a.Active = 1 AND a.OrderAssignmentStatusID_FK IN (1, 2, 4) AND ISNULL(a.Notes, N'') NOT LIKE N'${MARKER}%'
       AND a.AssignmentDate < CASE WHEN j.IsNightShift = 1 THEN DATEADD(day, -1, @Today) ELSE @Today END`,
  );
}

function moveToPast(uuids: string[], date: string): void {
  const list = uuids.map((uuid) => `'${uuid}'`).join(', ');
  const move = `UPDATE app.OrderAssignments SET AssignmentDate = '${date}' WHERE OrderAssignmentUUID IN (${list}); SELECT @@ROWCOUNT;`;
  expect(hostNumber(move), 'host assignments moved to the past').toBe(uuids.length);
  expect(driversNumber(move), 'DRIVERS assignments moved to the past').toBe(uuids.length);
}

function removeOrders(mark: number): void {
  const removed = runSeedScript('host-qc998.remove.sql', { BatchMark: String(mark) });
  if (!/REMOVED left=0/.test(removed)) throw new Error(`QC-998 rows are left behind in the host database:\n${removed}`);
}

test.describe(
  'Host changes reach DRIVERS by message: order edits, assignment date and loads, status, ticket decisions (QC-998)',
  { tag: ['@write', '@regression'] },
  () => {
    test.describe.configure({ mode: 'serial', timeout: 180_000 });
    test.skip(
      !canRunWorld(),
      'Needs the host, DRIVERS and Identity local databases, ADMIN_* and DRIVER_* accounts, APP_API_URL, DRIVERS_API_URL and MOBILE_CLIENT_ID (local only).',
    );

    let request: APIRequestContext;
    let world: World;
    let host: HostChangeSyncApi;
    let dispatch: HostDriverEventsApi;
    let assignments: HostAssignmentsApi;
    let driver: DriverTicketSubmitApi;
    let mark = 0;
    let orderId = 0;
    let deadLetters = { host: 0, drivers: 0 };
    const offer = { id: 0, uuid: '' };
    let work: Load = { id: 0, uuid: '', tripUuid: '', ticketUuid: '', ticketNumber: '', hostTicketId: 0 };

    const assignment = (overrides: Partial<AssignmentSave>): AssignmentSave => ({
      orderId,
      assignmentDate: hostToday(),
      vendorId: world.vendorOrgId,
      truckId: world.truckA,
      driverUserId: world.driver.hostUserId,
      truckCount: null,
      loadsAssigned: 2,
      notes: MARKER,
      ...overrides,
    });

    const hostStatus = (id: number) => hostNumber(`SELECT OrderAssignmentStatusID_FK FROM app.OrderAssignments WHERE OrderAssignmentID = ${id}`);

    const newAssignment = async (notes: string): Promise<{ id: number; uuid: string }> => {
      const created = await assignments.create(assignment({ assignmentDate: hostToday(), loadsAssigned: 1, notes }));
      expect(created.status, created.text).toBe(201);
      const made = { id: Number(created.data), uuid: '' };
      made.uuid = assignmentUuid(made.id);
      await expect.poll(() => driversAssignment(made.uuid, 'Status'), { message: 'JobOffered reaches DRIVERS', ...QUEUE }).toBe(String(STATUS.pending));
      return made;
    };

    const acceptByDriver = async (made: { id: number; uuid: string }) => {
      const accepted = await driver.accept(made.uuid);
      expect(accepted.status(), await accepted.text()).toBe(202);
      await expect.poll(() => hostStatus(made.id), { message: 'JobAccepted reaches the host', ...QUEUE }).toBe(STATUS.accepted);
    };

    const haul = async (made: { id: number; uuid: string }): Promise<string> => {
      const tripUuid = randomUUID();
      const begun = await driver.beginHaulWithTrip(made.uuid, tripUuid);
      expect(begun.status(), await begun.text()).toBe(202);
      await expect.poll(() => hostNumber(`SELECT COUNT(*) FROM app.Trips WHERE TripUUID = '${tripUuid}'`), { message: 'TripStarted', ...QUEUE }).toBe(1);
      const ended = await driver.endHaul(tripUuid);
      expect(ended.status(), await ended.text()).toBe(202);
      await expect.poll(() => hostNumber(`SELECT Status FROM app.Trips WHERE TripUUID = '${tripUuid}'`), { message: 'TripCompleted', ...QUEUE }).toBe(30);
      return tripUuid;
    };

    const haulAndSubmit = async (notes: string, ticketQuantity: number): Promise<Load> => {
      const made = await newAssignment(notes);
      await acceptByDriver(made);
      const tripUuid = await haul(made);

      const ticketUuid = randomUUID();
      const photo = { name: `${MARKER}-ticket.jpg`, mimeType: 'image/jpeg', buffer: fs.readFileSync(TICKET_JPEG) };
      const uploaded = await driver.upload(tripUuid, photo, { ticketUuid });
      expect(uploaded.status(), await uploaded.text()).toBe(202);
      await expect.poll(() => [20, 30].includes(Number(driversTicket(ticketUuid, 'Status'))), { message: 'the photo is read', ...OCR }).toBe(true);

      const ticketNumber = `QC998-${Date.now() % 100_000}`;
      const sent = await driver.submit(tripUuid, { ticketNumber, ticketDate: hostToday(), ticketQuantity });
      expect(sent.status(), await sent.text()).toBe(202);
      await expect
        .poll(() => hostNumber(`SELECT ISNULL(MIN(TicketID), 0) FROM app.Tickets WHERE TicketUUID = '${ticketUuid}' AND Active = 1`), {
          message: 'TicketSubmitted makes the host ticket',
          ...OCR,
        })
        .toBeGreaterThan(0);
      await expect
        .poll(() => driversTicket(ticketUuid, `Status, CASE WHEN ReceivedAt IS NULL THEN 'open' ELSE 'received' END`), {
          message: 'TicketReceived, now sent through the notifier, reaches DRIVERS',
          ...QUEUE,
        })
        .toBe('50|received');
      return {
        ...made,
        tripUuid,
        ticketUuid,
        ticketNumber,
        hostTicketId: hostNumber(`SELECT MIN(TicketID) FROM app.Tickets WHERE TicketUUID = '${ticketUuid}'`),
      };
    };

    const settledDeadLetters = async () => {
      await waitForQueues();
      return {
        host: hostNumber(`SELECT COUNT(*) FROM msg.wolverine_dead_letters`),
        drivers: driversNumber(`SELECT COUNT(*) FROM msg.wolverine_dead_letters`),
      };
    };

    const saveOrderWithTruckType = async (truckTypeId: number) => {
      const order = await host.order(orderId);
      const saved = await host.saveOrder(orderId, { ...order, truckTypeId });
      expect(saved.status(), await saved.text()).toBe(200);
    };

    const otherTruckType = () => {
      const current = hostNumber(`SELECT TruckTypeID_FK FROM app.Orders WHERE OrderID = ${orderId}`);
      return hostNumber(`SELECT TOP 1 TruckTypeID FROM app.List_TruckTypes WHERE Active = 1 AND TruckTypeID <> ${current} ORDER BY NEWID()`);
    };

    test.beforeAll(async ({ playwright }) => {
      test.setTimeout(480_000);
      request = await playwright.request.newContext({ ignoreHTTPSErrors: env.ignoreHttpsErrors });
      const hostUuid = localHostUuid();
      test.skip(!(await isDriversApiReachable(request)), 'The drivers API (DRIVERS_API_URL) is not running.');
      test.skip(
        !hostUuid || driversNumber(`SELECT COUNT(*) FROM app.Hosts WHERE HostUUID = '${hostUuid}' AND Active = 1`) === 0,
        'The host (EnvironmentSetting Messaging:HostUuid) is not an active host in DRIVERS.',
      );
      test.skip(
        driversValue(
          `SELECT CASE WHEN COL_LENGTH(N'app.Tickets', N'HostDecision') IS NULL OR COL_LENGTH(N'app.OrderAssignments', N'TruckTypeCode') IS NULL THEN 0 ELSE 1 END`,
        ) !== '1',
        'The DRIVERS database lacks the QC-998 migrations (app.Tickets.HostDecision, app.OrderAssignments.TruckTypeCode).',
      );
      test.skip(hostNumber(`SELECT COUNT(*) FROM app.Orders WHERE OrderID = ${SOURCE_ORDER_ID}`) === 0, `Needs order ${SOURCE_ORDER_ID} to copy.`);

      mark = batchMark();
      removeOrders(mark);
      world = await seedWorld(request, hostUuid);
      const made = runSeedScript('host-qc998.apply.sql', { SourceOrder: String(SOURCE_ORDER_ID), Today: hostToday() });
      orderId = Number(/ORDER:(\d+)/.exec(made)?.[1] ?? '0');
      expect(orderId, 'the throwaway order').toBeGreaterThan(0);

      deadLetters = {
        host: hostNumber(`SELECT COUNT(*) FROM msg.wolverine_dead_letters`),
        drivers: driversNumber(`SELECT COUNT(*) FROM msg.wolverine_dead_letters`),
      };

      const proposals = new ChangeProposalsApi(request);
      await proposals.signIn(ADMIN_EMAIL, env.admin!.password);
      await waitForHostToSeeOrganisations(proposals, world);

      host = new HostChangeSyncApi(request);
      dispatch = new HostDriverEventsApi(request);
      assignments = new HostAssignmentsApi(request);
      expect(await host.signIn(ADMIN_EMAIL, env.admin!.password), 'the throwaway host admin signs in').toBe(200);
      expect(await dispatch.signIn(ADMIN_EMAIL, env.admin!.password)).toBe(200);
      expect(await assignments.signIn(ADMIN_EMAIL, env.admin!.password)).toBe(200);
      driver = new DriverTicketSubmitApi(request, world.driver.token);
    });

    test.afterAll(async () => {
      try {
        if (world) {
          await new HostDriversMode(request).set('On');
          await waitForQueues();
        }
      } finally {
        try {
          removeOrders(mark);
          removeWorld();
        } finally {
          await restoreDriversMode(request, world);
          await request?.dispose();
        }
      }
    });

    test('HCS-01 a JobOffered for a linked driver stores the truck type code on the DRIVERS assignment', async () => {
      const created = await assignments.create(assignment({ assignmentDate: hostToday(), notes: `${MARKER} offer` }));
      expect(created.status, created.text).toBe(201);
      offer.id = Number(created.data);
      offer.uuid = assignmentUuid(offer.id);
      await expect
        .poll(() => driversAssignment(offer.uuid, 'Status, LoadsAssigned'), { message: 'JobOffered reaches DRIVERS', ...QUEUE })
        .toBe(`${STATUS.pending}|2`);
      expect(driversAssignment(offer.uuid, `ISNULL(TruckTypeCode, '-')`), 'the truck type code is stored').not.toBe('-');
    });

    test('HCS-02 saving the order with another truck type sends JobChanged, and DRIVERS gets the new truck type code', async () => {
      expect(offer.uuid, 'HCS-01 created the assignment').not.toBe('');
      const before = driversAssignment(offer.uuid, 'TruckTypeCode, Version');
      await saveOrderWithTruckType(otherTruckType());
      await expect.poll(() => driversAssignment(offer.uuid, 'TruckTypeCode, Version'), { message: 'JobChanged reaches DRIVERS', ...QUEUE }).not.toBe(before);
      expect(driversAssignment(offer.uuid, 'TruckTypeCode'), 'the truck type code changed').not.toBe(before!.split('|')[0]);
    });

    test('HCS-03 moving the assignment to tomorrow with 3 loads sends JobChanged with the date and loads, and DRIVERS applies them', async () => {
      expect(offer.uuid, 'HCS-01 created the assignment').not.toBe('');
      const tomorrow = addDays(hostToday(), 1);
      const moved = await assignments.update(offer.id, assignment({ assignmentDate: tomorrow, loadsAssigned: 3, notes: `${MARKER} offer` }));
      expect(moved.status, moved.text).toBe(200);
      await expect
        .poll(() => driversAssignment(offer.uuid, 'CONVERT(varchar(10), AssignmentDate, 23), LoadsAssigned, FulfillmentType'), {
          message: 'JobChanged moves the DRIVERS date and loads',
          ...QUEUE,
        })
        .toBe(`${tomorrow}|3|10`);
      expect(driversNumber(`SELECT COUNT(*) FROM app.OrderAssignments WHERE OrderAssignmentUUID = '${offer.uuid}'`), 'still one DRIVERS row').toBe(1);
    });

    test('HCS-04 a dispatcher setting Accepted then Rejected sends AssignmentStatusChanged each time, and DRIVERS follows without deleting the row', async () => {
      expect(offer.uuid, 'HCS-01 created the assignment').not.toBe('');
      const accepted = await dispatch.setStatus(offer.id, 'Accepted', `${MARKER} dispatcher accepted`);
      expect(accepted.status(), await accepted.text()).toBe(200);
      await expect.poll(() => driversAssignment(offer.uuid, 'Status'), { message: 'AssignmentStatusChanged accepted', ...QUEUE }).toBe(String(STATUS.accepted));

      const rejected = await dispatch.setStatus(offer.id, 'Rejected', `${MARKER} dispatcher rejected`);
      expect(rejected.status(), await rejected.text()).toBe(200);
      await expect.poll(() => driversAssignment(offer.uuid, 'Status'), { message: 'AssignmentStatusChanged rejected', ...QUEUE }).toBe(String(STATUS.rejected));
      expect(driversNumber(`SELECT COUNT(*) FROM app.OrderAssignments WHERE OrderAssignmentUUID = '${offer.uuid}'`), 'the row is kept (DH20)').toBe(1);
      expect(
        hostNumber(
          `SELECT COUNT(*) FROM app.OrderAssignmentHistory WHERE OrderAssignmentID_FK = ${offer.id} AND OrderAssignmentHistoryData LIKE N'Status % sent to the Driver.'`,
        ),
        'the host records each status it sent',
      ).toBe(2);
    });

    test('HCS-05 a Host edit of a Driver-submitted ticket sends TicketAdjusted: DRIVERS keeps the Driver values and stores the Host quantity beside them', async () => {
      work = await haulAndSubmit(`${MARKER} work`, 12.5);
      const submitted = { ticketNumber: work.ticketNumber, ticketDate: hostToday() };
      const jobId = hostNumber(`SELECT JobID_FK FROM app.Tickets WHERE TicketID = ${work.hostTicketId}`);

      const edited = await host.updateTicket({
        ticketId: work.hostTicketId,
        ticketNumber: submitted.ticketNumber,
        ticketDate: submitted.ticketDate,
        ticketQuantity: 11.25,
        jobCode: String(jobId),
      });
      expect(edited.status(), await edited.text()).toBe(200);
      await expect
        .poll(() => driversTicket(work.ticketUuid, `ISNULL(HostDecision, '-'), TicketQuantity, TicketNumber, CAST(HostBillingLocked AS int)`), {
          message: 'TicketAdjusted reaches DRIVERS',
          ...QUEUE,
        })
        .toBe(`adjusted|11.25|${submitted.ticketNumber}|0`);
      expect(driversTicket(work.ticketUuid, 'vendorTicketNumber, vendorTicketQuantity'), 'the Driver values are untouched in vendorTicket* (DH19)').toBe(`${submitted.ticketNumber}|12.50`);
    });

    test('HCS-06 removing the Driver ticket as a duplicate sends TicketRejected: DRIVERS keeps the ticket and marks the Host decision rejected', async () => {
      expect(work.hostTicketId, 'HCS-05 made the host ticket').toBeGreaterThan(0);
      const copy = hostValue(
        `DECLARE @Cols nvarchar(max) = (SELECT STRING_AGG(QUOTENAME(name), ',') FROM sys.columns WHERE object_id = OBJECT_ID(N'app.Tickets')
         AND is_identity = 0 AND is_computed = 0 AND system_type_id <> 189 AND name NOT IN (N'TicketUUID', N'TripID_FK'));
       DECLARE @Sql nvarchar(max) = N'INSERT app.Tickets (' + @Cols + N', TicketUUID, TripID_FK) SELECT ' + @Cols
         + N', NEWID(), NULL FROM app.Tickets WHERE TicketID = @Id; SELECT CAST(SCOPE_IDENTITY() AS int);';
       EXEC sp_executesql @Sql, N'@Id int', ${work.hostTicketId};`,
      );
      expect(Number(copy ?? '0'), 'a duplicate host ticket with the same number').toBeGreaterThan(0);

      const removed = await host.removeDuplicateTicket(work.hostTicketId);
      expect(removed.status(), await removed.text()).toBe(200);
      await expect
        .poll(() => driversTicket(work.ticketUuid, `ISNULL(HostDecision, '-'), ISNULL(HostDecisionReason, '-')`), {
          message: 'TicketRejected reaches DRIVERS',
          ...QUEUE,
        })
        .toBe('rejected|duplicate');
      expect(driversNumber(`SELECT COUNT(*) FROM app.Tickets WHERE TicketUUID = '${work.ticketUuid}' AND Active = 1`), 'the Driver ticket stays (DH20)').toBe(
        1,
      );
    });

    test('HCS-07 with Drivers:Mode Off an order save sends nothing, and DRIVERS keeps the earlier truck type code', async () => {
      expect(offer.uuid, 'HCS-01 created the assignment').not.toBe('');
      const pending = await assignments.create(assignment({ assignmentDate: addDays(hostToday(), 2), loadsAssigned: 1, notes: `${MARKER} mode` }));
      expect(pending.status, pending.text).toBe(201);
      const uuid = assignmentUuid(Number(pending.data));
      await expect.poll(() => driversAssignment(uuid, 'Status'), { message: 'JobOffered reaches DRIVERS', ...QUEUE }).toBe(String(STATUS.pending));
      const before = driversAssignment(uuid, 'TruckTypeCode, Version');

      await new HostDriversMode(request).set('Off');
      try {
        await expect.poll(() => new HostDriversMode(request).current(), QUEUE).toBe('Off');
        await saveOrderWithTruckType(otherTruckType());
        await expect.poll(queuesDrained, { message: 'both queues settle', ...QUEUE }).toBe(true);
        expect(driversAssignment(uuid, 'TruckTypeCode, Version'), 'nothing reached DRIVERS').toBe(before);
      } finally {
        await new HostDriversMode(request).set('On');
      }
    });

    test('HCS-08 nothing this run sent ended in either dead-letter table, and both outboxes drain', async () => {
      expect(await settledDeadLetters(), `dead letters before the run: host ${deadLetters.host}, drivers ${deadLetters.drivers}`).toEqual(deadLetters);
    });

    test('HCS-09 locking and unlocking a Bill and an Invoice that hold a Driver ticket sends TicketAdjusted with BillingLocked, and DRIVERS keeps the Driver values', async () => {
      const load = await haulAndSubmit(`${MARKER} billing`, 7.5);
      const made = runSeedScript('host-qc998-documents.apply.sql', { TicketId: String(load.hostTicketId), Today: hostToday() });
      const billId = Number(/BILL:(\d+)/.exec(made)?.[1] ?? '0');
      const invoiceId = Number(/INVOICE:(\d+)/.exec(made)?.[1] ?? '0');
      expect(billId, 'the throwaway bill').toBeGreaterThan(0);
      expect(invoiceId, 'the throwaway invoice').toBeGreaterThan(0);

      const billing = () => driversTicket(load.ticketUuid, `ISNULL(HostDecision, '-'), TicketQuantity, CAST(HostBillingLocked AS int)`);
      const steps = [
        { name: 'Bill lock', send: () => host.lockBill(billId, true), locked: 1 },
        { name: 'Bill unlock', send: () => host.lockBill(billId, false, `${MARKER} bill unlock`), locked: 0 },
        { name: 'Invoice lock', send: () => host.lockInvoice(invoiceId, true), locked: 1 },
        { name: 'Invoice unlock', send: () => host.lockInvoice(invoiceId, false, `${MARKER} invoice unlock`), locked: 0 },
      ];
      for (const step of steps) {
        const answered = await step.send();
        const text = await answered.text();
        test.skip(
          answered.status() === 400 && STORAGE_MISSING.test(text),
          'DocumentArchive is not configured on the host API, so a lock cannot save its copy.',
        );
        expect(answered.status(), `${step.name}: ${text}`).toBe(200);
        await expect.poll(billing, { message: `${step.name} sends TicketAdjusted with BillingLocked ${step.locked}`, ...QUEUE }).toBe(`-|7.50|${step.locked}`);
        expect(driversTicket(load.ticketUuid, 'TicketNumber, TicketQuantity'), `${step.name}: the Driver values are untouched (DH19)`).toBe(
          `${load.ticketNumber}|7.50`,
        );
      }
    });

    test('HCS-10 the overnight sweep sends AssignmentStatusChanged: DRIVERS sets Pending to no-answer, Accepted to no-show and Running to complete', async () => {
      const hangfire = new HostHangfireDashboard(request);
      test.skip(
        !(await hangfire.canTrigger()),
        'The host Hangfire dashboard cannot start jobs (needs Cache:Redis:ConnectionString, DispatchSnapshot:ScheduleEnabled, DashboardEnabled and DashboardAllowAnonymous in Development).',
      );
      test.skip(otherStaleAssignments() > 0, 'Other past-dated open assignments exist in the host database; the sweep would change them too.');

      const pending = await newAssignment(`${MARKER} sweep pending`);
      const accepted = await newAssignment(`${MARKER} sweep accepted`);
      await acceptByDriver(accepted);
      const running = await newAssignment(`${MARKER} sweep running`);
      await acceptByDriver(running);
      await haul(running);
      expect(hostStatus(running.id), 'the ended haul leaves the assignment Running').toBe(STATUS.running);

      const swept = [pending, accepted, running];
      moveToPast(
        swept.map((made) => made.uuid),
        addDays(hostToday(), -2),
      );
      const triggered = await hangfire.trigger(SWEEP_JOB);
      expect([200, 204], `trigger ${SWEEP_JOB}: ${triggered.status()} ${await triggered.text()}`).toContain(triggered.status());

      const closed = `${STATUS.noAnswer}|${STATUS.noShow}|${STATUS.complete}`;
      await expect.poll(() => swept.map((made) => hostStatus(made.id)).join('|'), { message: 'the sweep closes the host day', ...QUEUE }).toBe(closed);
      await expect
        .poll(() => swept.map((made) => driversAssignment(made.uuid, 'Status')).join('|'), {
          message: 'AssignmentStatusChanged reaches DRIVERS for each',
          ...QUEUE,
        })
        .toBe(closed);
      expect(
        hostNumber(
          `SELECT COUNT(*) FROM app.OrderAssignmentHistory WHERE OrderAssignmentID_FK IN (${swept.map((made) => made.id).join(', ')})
           AND OrderAssignmentHistoryData IN (N'Status no-answer sent to the Driver.', N'Status no-show sent to the Driver.', N'Status complete sent to the Driver.')`,
        ),
        'the host records each status it sent',
      ).toBe(3);
    });

    test('HCS-11 a late offline Begin Haul on a No show assignment completes it in DRIVERS and on the host, and the host sends no AssignmentStatusChanged back', async () => {
      const late = await newAssignment(`${MARKER} late`);
      await acceptByDriver(late);
      const noShow = await dispatch.setStatus(late.id, 'NoShow', `${MARKER} dispatcher no show`);
      expect(noShow.status(), await noShow.text()).toBe(200);
      await expect.poll(() => driversAssignment(late.uuid, 'Status'), { message: 'AssignmentStatusChanged no-show', ...QUEUE }).toBe(String(STATUS.noShow));

      const past = addDays(hostToday(), -2);
      moveToPast([late.uuid], past);
      const statusMessages = () =>
        driversNumber(
          `SELECT COUNT(*) FROM msg.wolverine_incoming_envelopes WHERE message_type = 'assignment-status-changed.V1' AND CAST(body AS varchar(max)) LIKE '%${late.uuid}%'`,
        );
      const before = statusMessages();

      const tripUuid = randomUUID();
      const begun = await driver.send({
        method: 'POST',
        path: `/driver/assignments/${late.uuid}/begin-haul`,
        data: { tripUuid, deviceStartedAt: `${past}T18:00:00Z`, isOfflineSync: true },
      });
      expect(begun.status(), await begun.text()).toBe(202);
      expect(driversAssignment(late.uuid, 'Status'), 'DRIVERS completes the No show assignment').toBe(String(STATUS.complete));
      await expect.poll(() => hostNumber(`SELECT COUNT(*) FROM app.Trips WHERE TripUUID = '${tripUuid}'`), { message: 'TripStarted', ...QUEUE }).toBe(1);
      await expect.poll(() => hostStatus(late.id), { message: 'the host completes it too', ...QUEUE }).toBe(STATUS.complete);
      expect(
        hostNumber(
          `SELECT COUNT(*) FROM app.OrderAssignmentHistory WHERE OrderAssignmentID_FK = ${late.id} AND OrderAssignmentHistoryData LIKE N'%synced after the overnight close.%'`,
        ),
        'the host records the late load',
      ).toBe(1);

      expect(await settledDeadLetters(), `dead letters before the run: host ${deadLetters.host}, drivers ${deadLetters.drivers}`).toEqual(deadLetters);
      expect(statusMessages(), 'no AssignmentStatusChanged came back to DRIVERS (D93)').toBe(before);
      expect(
        hostNumber(
          `SELECT COUNT(*) FROM app.OrderAssignmentHistory WHERE OrderAssignmentID_FK = ${late.id} AND OrderAssignmentHistoryData = N'Status complete sent to the Driver.'`,
        ),
        'the host sent no status for it',
      ).toBe(0);
      expect(driversAssignment(late.uuid, 'Status'), 'DRIVERS stays Complete').toBe(String(STATUS.complete));
    });
  },
);
