import { randomUUID } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { expect, type APIRequestContext, type PlaywrightWorkerArgs } from '@playwright/test';
import { env, TEST_DATA_DIR } from '@config/env.config';
import { HostAssignmentsApi } from '@api/host-assignments.api';
import { PasswordGrantApi } from '@api/password-grant.api';
import { HostTicketsApi } from '@api/ticket-corrections.api';
import { DriverTicketSubmitApi } from '@api/ticket-submit.api';
import { DriverSyncApi, type TicketFile } from '@api/driver-sync.api';
import { queryDriversDb, querySingleValue, runDriversSeedScript, runIdentitySeedScript, runSeedScript } from '@utils/localDb';

/**
 * QC-1291: the data the ticket correction cases work on (seed/*-qc1291.*.sql) and the real paths that make a ticket:
 * assignment in the host, haul and photo in the Drivers API, Submit, and the office and Vendor Portal uploads.
 */
export const QC1291 = {
  driverEmail: 'e2e.qc1291.driver@example.com',
  vendorEmail: 'e2e.qc1291.vendor@example.com',
  billingEmail: 'e2e.qc1291.billing@example.com',
  marker: 'e2e-qc1291',
  sourceOrder: 25,
};

const PHOTO = path.join(TEST_DATA_DIR, 'qc803', 'logo-solid.jpg');
const SYNC = { timeout: 30_000, intervals: [500, 1_000, 2_000] };
const READ = { timeout: 90_000, intervals: [1_000, 2_000, 5_000] };

export interface Load {
  tripUuid: string;
  tripId: number;
  sequence: number;
}

export interface Assignment {
  id: number;
  uuid: string;
  date: string;
  loads: Load[];
}

export interface DriverTicket {
  id: number;
  uuid: string;
  number: string;
  quantity: number;
}

export interface World {
  orderId: number;
  jobId: number;
  vendorId: number;
  truckId: number;
  driverUserId: string;
  admin: HostTicketsApi;
  billing: HostTicketsApi;
  vendor: HostTicketsApi;
  driver: DriverTicketSubmitApi;
  driverToken: string;
  driverSync: DriverSyncApi;
  assignments: HostAssignmentsApi;
  contexts: APIRequestContext[];
}

export function hostToday(addDays = 0): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: env.appTimeZone ?? 'America/Chicago' }).format(new Date());
  const date = new Date(`${today}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + addDays);
  return date.toISOString().slice(0, 10);
}

export function hostNumber(query: string): number {
  return Number(querySingleValue(query) ?? '0');
}

/** A ticket number no other run has used; digits only, as a scale ticket prints it. */
export function newTicketNumber(): string {
  return `91${Date.now().toString().slice(-7)}${Math.floor(Math.random() * 90 + 10)}`;
}

/** A photo the local OCR stub reads as these values (scripts/s3-ocr-stub.mjs); without `read` it is a failed read. */
export function photo(read?: { number: string; date: string; quantity: number }): TicketFile {
  const marker = read ? `E2EOCR${JSON.stringify({ ticket_number: read.number, date: usDate(read.date), net: String(read.quantity) })}` : randomUUID();
  return { name: `${QC1291.marker}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.concat([fs.readFileSync(PHOTO), Buffer.from(marker)]) };
}

function usDate(iso: string): string {
  const [year, month, day] = iso.split('-');
  return `${month}/${day}/${year}`;
}

export async function openWorld(playwright: PlaywrightWorkerArgs['playwright']): Promise<World> {
  const password = env.appAdmin!.password;
  runIdentitySeedScript('identity-qc1291.apply.sql', { SourceEmail: env.appAdmin!.email });
  const output = runSeedScript('host-qc1291.apply.sql', {
    IdentityDb: env.identitySql!.database,
    AdminEmail: env.appAdmin!.email,
    Today: hostToday(),
    SourceOrder: String(QC1291.sourceOrder),
  });
  const ids = /WORLD:(\d+),(\d+),(\d+),(\d+),([0-9a-f-]+)/i.exec(output);
  if (!ids) throw new Error(`host-qc1291.apply.sql did not print the world: ${output}`);
  const [, orderId, jobId, vendorId, truckId, driverUserId] = ids;
  const hostUuid = querySingleValue(`SELECT PropertyValue FROM app.EnvironmentSetting WHERE GroupName = N'Messaging' AND PropertyName = N'HostUuid'`)!;
  runDriversSeedScript('drivers-qc1291.apply.sql', { UserId: driverUserId, HostUuid: hostUuid });
  cleanActivity();

  const contexts: APIRequestContext[] = [];
  const context = async (): Promise<APIRequestContext> => {
    const created = await playwright.request.newContext({ ignoreHTTPSErrors: env.ignoreHttpsErrors });
    contexts.push(created);
    return created;
  };
  const signedIn = async (email: string): Promise<HostTicketsApi> => {
    const api = new HostTicketsApi(await context());
    expect(await api.signIn(email, password), `${email} signs in to the host API`).toBe(200);
    return api;
  };

  const assignments = new HostAssignmentsApi(await context());
  expect(await assignments.signIn(env.appAdmin!.email, password), 'the host admin signs in to the host API').toBe(200);
  const driverContext = await context();
  const token = await new PasswordGrantApi(await context()).passwordGrant(QC1291.driverEmail, password);
  expect(token.status, `driver password grant: ${token.body.error ?? ''} ${token.body.error_description ?? ''}`).toBe(200);

  return {
    orderId: Number(orderId),
    jobId: Number(jobId),
    vendorId: Number(vendorId),
    truckId: Number(truckId),
    driverUserId,
    admin: await signedIn(env.appAdmin!.email),
    billing: await signedIn(QC1291.billingEmail),
    vendor: await signedIn(QC1291.vendorEmail),
    driver: new DriverTicketSubmitApi(driverContext, token.body.access_token!),
    driverToken: token.body.access_token!,
    driverSync: new DriverSyncApi(driverContext, token.body.access_token!),
    assignments,
    contexts,
  };
}

export function cleanActivity(): void {
  runSeedScript('host-qc1291.remove.sql');
  runDriversSeedScript('drivers-qc1291.remove.sql');
}

export async function closeWorld(world: World | undefined): Promise<void> {
  cleanActivity();
  for (const context of world?.contexts ?? []) await context.dispose();
}

/** An assignment for the world's Driver and Truck, with `hauled` loads taken through Begin Haul and End Haul. */
export async function haul(world: World, hauled: number, options: { planned?: number; date?: string } = {}): Promise<Assignment> {
  const date = options.date ?? hostToday();
  const created = await world.assignments.create({
    orderId: world.orderId,
    assignmentDate: date,
    vendorId: world.vendorId,
    truckId: world.truckId,
    driverUserId: world.driverUserId,
    truckCount: null,
    loadsAssigned: options.planned ?? Math.max(hauled, 1),
    notes: QC1291.marker,
  });
  expect(created.status, created.text).toBeLessThan(300);
  const id = hostNumber(`SELECT MAX(OrderAssignmentID) FROM app.OrderAssignments WHERE Notes = N'${QC1291.marker}' AND TruckID_FK = ${world.truckId}`);
  const uuid = querySingleValue(`SELECT LOWER(CONVERT(nvarchar(36), OrderAssignmentUUID)) FROM app.OrderAssignments WHERE OrderAssignmentID = ${id}`)!;
  await expect
    .poll(() => queryDriversDb(`SELECT COUNT(*) FROM app.OrderAssignments WHERE OrderAssignmentUUID = '${uuid}'`), {
      message: 'the assignment reaches DRIVERS',
      ...SYNC,
    })
    .toBe('1');

  const assignment: Assignment = { id, uuid, date, loads: [] };
  if (hauled === 0) return assignment;
  const accepted = await world.driver.accept(uuid);
  expect(accepted.status(), await accepted.text()).toBeLessThan(300);
  for (let load = 0; load < hauled; load++) await haulLoad(world, assignment);
  return assignment;
}

export async function haulLoad(world: World, assignment: Assignment): Promise<Load> {
  const tripUuid = randomUUID();
  const begun = await world.driver.beginHaulWithTrip(assignment.uuid, tripUuid);
  expect(begun.status(), await begun.text()).toBeLessThan(300);
  const ended = await world.driver.endHaul(tripUuid);
  expect(ended.status(), await ended.text()).toBeLessThan(300);
  await expect
    .poll(() => hostNumber(`SELECT COUNT(*) FROM app.Trips WHERE TripUUID = '${tripUuid}' AND TripCompletedAt IS NOT NULL`), {
      message: 'the finished load reaches the host',
      ...SYNC,
    })
    .toBe(1);
  const load = {
    tripUuid,
    tripId: hostNumber(`SELECT TripID FROM app.Trips WHERE TripUUID = '${tripUuid}'`),
    sequence: hostNumber(`SELECT TripSequence FROM app.Trips WHERE TripUUID = '${tripUuid}'`),
  };
  assignment.loads.push(load);
  return load;
}

export async function uploadPhoto(world: World, load: Load, read: { number: string; date: string; quantity: number }): Promise<string> {
  const uuid = randomUUID();
  const uploaded = await world.driver.upload(load.tripUuid, photo(read), { ticketUuid: uuid });
  expect(uploaded.status(), await uploaded.text()).toBe(202);
  await expect.poll(async () => (await world.driver.ticketTrip(load.tripUuid)).canSubmitTicket, { message: 'the photo is read', ...READ }).toBe(true);
  return uuid;
}

/** Upload and Submit in the Drivers API, then wait for the host's copy. */
export async function driverTicket(world: World, load: Load, date: string, options: { number?: string; quantity?: number } = {}): Promise<DriverTicket> {
  const number = options.number ?? newTicketNumber();
  const quantity = options.quantity ?? 12.5;
  const uuid = await uploadPhoto(world, load, { number, date, quantity });
  const submitted = await world.driver.submit(load.tripUuid, { ticketNumber: number, ticketDate: date, ticketQuantity: quantity });
  expect(submitted.status(), await submitted.text()).toBeLessThan(300);
  await expect
    .poll(() => hostNumber(`SELECT COUNT(*) FROM app.Tickets WHERE TicketUUID = '${uuid}' AND Active = 1`), {
      message: 'the submitted ticket reaches the host',
      ...SYNC,
    })
    .toBe(1);
  return { id: hostNumber(`SELECT TicketID FROM app.Tickets WHERE TicketUUID = '${uuid}' AND Active = 1`), uuid, number, quantity };
}

export interface UploadedTicket {
  id: number;
  number: string;
  quantity: number;
}

export interface Batch {
  id: number;
  tickets: UploadedTicket[];
}

/**
 * Tickets > Upload Tickets (`internal`) or the Vendor Portal's upload (`vendor`): one photo per ticket into one batch, then
 * the reading (process-batch), which makes the tickets. `expectedCount` / `expectedQuantity` are the office's batch totals.
 */
export async function uploadedTickets(
  world: World,
  source: 'internal' | 'vendor',
  count = 1,
  totals: { expectedCount?: number; expectedQuantity?: number } = {},
): Promise<Batch> {
  const api = source === 'internal' ? world.billing : world.vendor;
  const base = source === 'internal' ? 'ticket' : 'vendor';
  const reads = Array.from({ length: count }, () => ({ number: newTicketNumber(), date: hostToday(), quantity: 10.25 }));
  const fields: Record<string, string> = { TruckId: String(world.truckId) };
  if (totals.expectedCount !== undefined) fields.ExpectedTicketCount = String(totals.expectedCount);
  if (totals.expectedQuantity !== undefined) fields.ExpectedQuantity = String(totals.expectedQuantity);

  const first = await api.form(`${base}/batch-upload`, { ...fields, files: photo(reads[0]) });
  const batchId = Number(/"TicketBatchId":(\d+)/.exec(first.text)?.[1] ?? 0);
  expect(batchId, `${base}/batch-upload answered ${first.status}: ${first.text.slice(0, 600)}`).toBeGreaterThan(0);
  for (const read of reads.slice(1)) {
    const next = await api.form(`${base}/batch-upload/${batchId}`, { files: photo(read) });
    expect(next.status, next.text).toBe(200);
  }
  const marked = await api.post(`${base}/mark-uploaded/${batchId}`);
  expect(marked.status, marked.text).toBe(200);
  const processed = await api.stream(`${base}/process-batch/${batchId}`);
  expect(processed.status, processed.text.slice(0, 600)).toBe(200);

  await expect
    .poll(() => hostNumber(`SELECT COUNT(*) FROM app.Tickets WHERE TicketBatchID_FK = ${batchId} AND Active = 1`), {
      message: `batch ${batchId} has its ${count} ticket(s): ${processed.text.slice(-400)}`,
      ...READ,
    })
    .toBe(count);
  // The host re-encodes an office or Vendor Portal photo, which drops the stub's marker, so the values are typed in as
  // Ticket Details > Save does.
  const ids = querySingleValue(`SELECT STRING_AGG(TicketID, ',') WITHIN GROUP (ORDER BY TicketID) FROM app.Tickets WHERE TicketBatchID_FK = ${batchId}`)!
    .split(',')
    .map(Number);
  const tickets: UploadedTicket[] = [];
  for (const [index, read] of reads.entries()) {
    const id = ids[index];
    const saved = await world.admin.form('ticket/update', {
      TicketId: String(id),
      TicketNumber: read.number,
      JobCode: jobCode(world),
      TicketDate: read.date,
      TicketQuantity: String(read.quantity),
    });
    expect(saved.status, `ticket/update ${id}: ${saved.text}`).toBe(200);
    tickets.push({ id, number: read.number, quantity: read.quantity });
  }
  return { id: batchId, tickets };
}

export function jobCode(world: World): string {
  return `JOB${String(world.jobId).padStart(4, '0')}`;
}

/** The load of a Ticket Activity row for the world's Truck. */
export interface ActivityLoad {
  tripId: number;
  tripSequence: number;
  ticketId: number | null;
  ticketNumber: string | null;
  hasTicket: boolean;
  unattachedTicketCount: number;
  isOnDocument: boolean;
}

export interface ActivityRow {
  truckId: number;
  loadsHauled: number;
  missingTickets: number;
  tickets: ActivityLoad[];
  unlinkedTickets: { ticketId: number }[];
}

export async function activityRow(world: World, date: string): Promise<ActivityRow> {
  const answer = await world.admin.ticketActivity(date);
  expect(answer.status, answer.text.slice(0, 500)).toBe(200);
  const row = (answer.data as { rows: ActivityRow[] }).rows.find((r) => r.truckId === world.truckId);
  expect(row, `Ticket Activity ${date} has a row for the QC-1291 Truck`).toBeDefined();
  return row!;
}

/** The host's ticket: Active | TripID | number | quantity | batch. */
export function hostTicket(id: number): string {
  return querySingleValue(
    `SELECT CONCAT(Active, '|', ISNULL(TripID_FK, 0), '|', TicketNumber, '|', CAST(TicketQuantity AS decimal(9,2)), '|', TicketBatchID_FK) FROM app.Tickets WHERE TicketID = ${id}`,
  )!;
}

/** The ticket the host has on a load (Trips.TicketID_FK), 0 when the load is empty. */
export function ticketOnLoad(tripId: number): number {
  return hostNumber(`SELECT ISNULL(TicketID_FK, 0) FROM app.Trips WHERE TripID = ${tripId}`);
}

/** DRIVERS' load for a ticket (empty GUID when on none) and the host's decision on it. */
export function driversTicket(uuid: string): { tripUuid: string; decision: string; reason: string } {
  const [tripUuid, decision, reason] = (
    queryDriversDb(
      `SELECT CONCAT(LOWER(CONVERT(nvarchar(36), TripUUID)), '|', HostDecision, '|', HostDecisionReason) FROM app.Tickets WHERE TicketUUID = '${uuid}'`,
    ) ?? '||'
  ).split('|');
  return { tripUuid, decision, reason };
}

export const NO_LOAD = '00000000-0000-0000-0000-000000000000';

/**
 * Moves an assignment and its loads back by whole days in both databases, for the "a day from last week" cases: the host
 * offers no assignment on a past day, so it is made and hauled today first.
 */
export function backdate(assignment: Assignment, days: number): void {
  querySingleValue(
    `UPDATE app.OrderAssignments SET AssignmentDate = DATEADD(day, -${days}, AssignmentDate) WHERE OrderAssignmentID = ${assignment.id}; UPDATE app.Trips SET TripStartedAt = DATEADD(day, -${days}, TripStartedAt), TripCompletedAt = DATEADD(day, -${days}, TripCompletedAt) WHERE OrderAssignmentID_FK = ${assignment.id}; SELECT 1`,
  );
  queryDriversDb(
    `UPDATE app.OrderAssignments SET AssignmentDate = DATEADD(day, -${days}, AssignmentDate) WHERE OrderAssignmentUUID = '${assignment.uuid}'; UPDATE app.Trips SET TripStartedAt = DATEADD(day, -${days}, TripStartedAt), TripCompletedAt = DATEADD(day, -${days}, TripCompletedAt) WHERE OrderAssignmentUUID = '${assignment.uuid}'; SELECT 1`,
  );
  assignment.date = hostToday(-days);
}

/** The Driver's ticket as GET /sync gives it to the phone. */
export async function phoneTicket(world: World, uuid: string): Promise<{ isRejected: boolean; rejectedReason: string | null; tripUuid: string | null }> {
  const payload = (await world.driverSync.changes()) as unknown as {
    tickets?: { ticketUuid: string; isRejected: boolean; rejectedReason: string | null; tripUuid: string | null }[];
  };
  const found = payload.tickets?.find((t) => t.ticketUuid.toLowerCase() === uuid.toLowerCase());
  expect(found, `GET /sync carries ticket ${uuid}: keys ${Object.keys(payload).join(',')}`).toBeDefined();
  return found!;
}
