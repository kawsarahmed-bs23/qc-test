import * as fs from 'fs';
import { randomUUID } from 'crypto';
import { test, expect } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { canSeedLocalDb, canUseDriversDb, canUseIdentityDb, queryDriversDb, querySingleValue } from '@utils/localDb';
import {
  activityRow,
  cleanActivity,
  closeWorld,
  driversTicket,
  driverTicket,
  haul,
  hostNumber,
  hostTicket,
  hostToday,
  newTicketNumber,
  NO_LOAD,
  openWorld,
  phoneTicket,
  ticketOnLoad,
  uploadedTickets,
  type Assignment,
  type DriverTicket,
  type World,
} from '@utils/qc1291World';

const SYNC = { timeout: 30_000, intervals: [500, 1_000, 2_000] };

function pushesTo(token: string): string[] {
  if (!env.expoStubLog || !fs.existsSync(env.expoStubLog)) return [];
  return fs
    .readFileSync(env.expoStubLog, 'utf8')
    .split('\n')
    .filter(Boolean)
    .flatMap(
      (line) =>
        (JSON.parse(line) as { at: string; messages?: { to?: string; title?: string; body?: string; data?: unknown }[] }).messages?.map((m) => ({
          at: (JSON.parse(line) as { at: string }).at,
          ...m,
        })) ?? [],
    )
    .filter((message) => message.to === token)
    .map((message) => `${message.at} ${message.title ?? '(silent)'} ${JSON.stringify(message.data ?? {})}`);
}

/** Host and Driver App agree: the ticket is on that load (or on none) in the host, in DRIVERS and in the phone's sync. */
async function expectOnLoad(world: World, ticket: DriverTicket, load: Assignment['loads'][number] | null): Promise<void> {
  expect(hostTicket(ticket.id).split('|')[1], `host: ticket ${ticket.number}`).toBe(String(load?.tripId ?? 0));
  if (load) expect(ticketOnLoad(load.tripId)).toBe(ticket.id);
  await expect.poll(() => driversTicket(ticket.uuid).tripUuid, { message: 'DRIVERS follows', ...SYNC }).toBe(load?.tripUuid.toLowerCase() ?? NO_LOAD);
  const onPhone = (await phoneTicket(world, ticket.uuid)).tripUuid;
  expect(onPhone?.toLowerCase() ?? null, 'the phone follows').toBe(load?.tripUuid.toLowerCase() ?? null);
}

async function openForTicket(world: World, tripUuid: string): Promise<boolean> {
  const trip = (await (await world.driver.ticketStatus(tripUuid)).json()).data as { openForTicket: boolean };
  return trip.openForTicket;
}

test.describe('Ticket corrections: Move, Attach, Detach and Regression (QC-1291)', { tag: ['@write', '@regression'] }, () => {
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

  test('TMOV-01 QC-1291 Move 1: a ticket moves to an empty load of the same Truck and day; host and Driver App agree and nothing is pushed', async () => {
    const token = `ExponentPushToken[qc1291-${randomUUID()}]`;
    const registered = await world.driverSync.registerDevice({ token, platform: 'android', deviceId: 'qc1291-push', language: 'en' });
    expect(registered.status(), await registered.text()).toBeLessThan(300);
    const assignment = await haul(world, 2);
    const [first, second] = assignment.loads;
    const ticket = await driverTicket(world, first, assignment.date);
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const shown = () => pushesTo(token).filter((push) => !push.includes('(silent)'));
    const pushed = shown().length;

    const targets = (await world.admin.moveTargets(ticket.id)).data!;
    expect(targets.targets.map((t) => t.tripId)).toEqual([second.tripId]);
    const moved = await world.admin.move(ticket.id, second.tripId);
    expect(moved.status, moved.text).toBe(200);

    await expectOnLoad(world, ticket, second);
    expect(ticketOnLoad(first.tripId)).toBe(0);
    expect(await openForTicket(world, first.tripUuid), 'the load it left takes a new ticket').toBe(true);
    expect(await openForTicket(world, second.tripUuid)).toBe(false);
    expect(
      querySingleValue(
        `SELECT COUNT(*) FROM app.TicketHistory WHERE TicketID_FK = ${ticket.id} AND TicketHistoryData LIKE N'%moved from load ${first.sequence} to load ${second.sequence}%'`,
      ),
    ).toBe('1');
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    expect(shown(), `a move shows no notification; pushes: ${pushesTo(token).join(' // ')}`).toHaveLength(pushed);
  });

  test('TMOV-02 QC-1291 Move 2: a move onto a load with a ticket is refused; detach both and attach each to exchange them', async () => {
    const assignment = await haul(world, 2);
    const [first, second] = assignment.loads;
    const a = await driverTicket(world, first, assignment.date);
    const b = await driverTicket(world, second, assignment.date);

    expect((await world.admin.moveTargets(a.id)).data!.targets).toEqual([]);
    const refused = await world.admin.move(a.id, second.tripId);
    expect([refused.status, refused.text]).toEqual([400, expect.stringContaining(`Load ${second.sequence} already has a ticket.`)]);

    for (const load of [first, second]) expect((await world.admin.detach(load.tripId)).status).toBe(200);
    for (const [load, ticket] of [
      [first, b],
      [second, a],
    ] as const) {
      const attached = await world.admin.attach(load.tripId, ticket.id);
      expect(attached.status, attached.text).toBe(200);
    }
    await expectOnLoad(world, b, first);
    await expectOnLoad(world, a, second);
  });

  test('TMOV-03 QC-1291 Move 3: after a Detach the Driver uploads a new ticket to the load, and attaching the old one is refused', async () => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const old = await driverTicket(world, load, assignment.date);
    expect((await world.admin.detach(load.tripId)).status).toBe(200);
    await expectOnLoad(world, old, null);
    await expect.poll(() => openForTicket(world, load.tripUuid), SYNC).toBe(true);

    const replacement = await driverTicket(world, load, assignment.date);
    const refused = await world.admin.attach(load.tripId, old.id);
    expect([refused.status, refused.text]).toEqual([400, expect.stringContaining(`already has a ticket`)]);
    expect(ticketOnLoad(load.tripId)).toBe(replacement.id);
    expect(hostTicket(old.id).split('|')[0], 'the old ticket is still a ticket').toBe('1');
  });

  test('TMOV-04 QC-1291 Move 4: a detached ticket that is never attached is still invoiced and billed with its batch', async () => {
    // A day no other ticket of the copied data is on, so Create Invoice picks up only this one.
    const date = hostToday(-9);
    const assignment = await haul(world, 1);
    const ticket = await driverTicket(world, assignment.loads[0], date);
    expect((await world.admin.detach(assignment.loads[0].tripId)).status).toBe(200);
    const invoice = await world.admin.createInvoice(world.jobId, [date]);
    const bill = await world.admin.createBill(world.vendorId, [world.truckId]);
    expect([invoice.status, bill.status], `${invoice.text} ${bill.text}`).toEqual([201, 201]);
    for (const table of ['app.InvoiceRows', 'app.BillRows']) {
      expect(hostNumber(`SELECT COUNT(*) FROM ${table} WHERE TicketID_FK = ${ticket.id}`), table).toBeGreaterThan(0);
    }
  });

  test('TMOV-05 QC-1291 Move 5: the Attach count and dialog on a Missing load show Driver App tickets only', async ({ ticketCorrectionsPage }) => {
    const assignment = await haul(world, 1);
    const [load] = assignment.loads;
    const ticket = await driverTicket(world, load, assignment.date);
    expect((await world.admin.detach(load.tripId)).status).toBe(200);
    const vendor = (await uploadedTickets(world, 'vendor')).tickets[0];
    const office = (await uploadedTickets(world, 'internal')).tickets[0];

    const row = await activityRow(world, assignment.date);
    expect([row.tickets[0].hasTicket, row.tickets[0].unattachedTicketCount]).toEqual([false, 1]);
    expect(row.unlinkedTickets.map((t) => t.ticketId)).toEqual([ticket.id]);
    const candidates = (await world.admin.candidates(load.tripId)).text;
    expect(candidates).toContain(ticket.number);
    expect(candidates).not.toContain(vendor.number);
    expect(candidates).not.toContain(office.number);
    for (const other of [vendor, office]) {
      const refused = await world.admin.attach(load.tripId, other.id);
      expect([refused.status, refused.text]).toEqual([400, expect.stringContaining('Only Driver App tickets can be attached to a load.')]);
    }

    await ticketCorrectionsPage.signIn(env.appAdmin!);
    await ticketCorrectionsPage.openTruck(assignment.date, 'E2E QC-1291 Truck');
    await expect(ticketCorrectionsPage.load(load.sequence)).toContainText('1 unattached ticket');
    await ticketCorrectionsPage.openAttach(load.sequence);
    await expect(ticketCorrectionsPage.attachRows).toHaveCount(1);
    await expect(ticketCorrectionsPage.attachRows).toContainText(ticket.number);
  });

  test('TMOV-06 QC-1291 Move 6: a load assigned and never hauled is not shown as Missing', async () => {
    const assignment = await haul(world, 1, { planned: 3 });
    const before = await activityRow(world, assignment.date);
    expect([before.loadsHauled, before.missingTickets, before.tickets.length]).toEqual([1, 1, 1]);

    cleanActivity();
    await haul(world, 0, { planned: 2 });
    const rows = ((await world.admin.ticketActivity(assignment.date)).data as { rows: { truckId: number; missingTickets: number; tickets: unknown[] }[] }).rows;
    const idle = rows.find((r) => r.truckId === world.truckId);
    expect([idle?.missingTickets ?? 0, idle?.tickets.length ?? 0]).toEqual([0, 0]);
  });

  test('TMOV-07 QC-1291 Move 7: there is no way to upload a ticket in Ticket Activity', async ({ ticketCorrectionsPage }) => {
    const assignment = await haul(world, 1);
    await ticketCorrectionsPage.signIn(env.appAdmin!);
    await ticketCorrectionsPage.openTruck(assignment.date, 'E2E QC-1291 Truck');
    await expect(ticketCorrectionsPage.load(1)).toContainText('Missing');
    await ticketCorrectionsPage.expectNoUpload();
  });

  test('TREG-01 QC-1291 Regression 1: the QC-1256 steps now end with the correct ticket on Load 2', async () => {
    const assignment = await haul(world, 2);
    const [first, second] = assignment.loads;
    const wrong = newTicketNumber();
    const onFirst = await driverTicket(world, first, assignment.date, { number: wrong });

    // The same ticket is uploaded and submitted for Load 2 as well (replacing before Submit is TDRV-01).
    const submitted = await driverTicket(world, second, assignment.date, { number: wrong });

    await test.step('Dispatch rejects the Load 2 ticket and the Driver uploads the correct one', async () => {
      expect((await world.admin.dispatchReject(submitted.id, 'wrong-load', 'Wrong ticket for this load. Upload the right one.')).status).toBe(200);
      await expect.poll(() => openForTicket(world, second.tripUuid), SYNC).toBe(true);
    });
    const correct = await driverTicket(world, second, assignment.date);

    expect([ticketOnLoad(first.tripId), ticketOnLoad(second.tripId)]).toEqual([onFirst.id, correct.id]);
    expect((await activityRow(world, assignment.date)).missingTickets).toBe(0);
  });

  test('TREG-02 QC-1291 Regression 2: the duplicate comparison (QC-1122, QC-1123) still flags and rejects a duplicate', async () => {
    const assignment = await haul(world, 2);
    const [first, second] = assignment.loads;
    const a = await driverTicket(world, first, assignment.date);
    const b = await driverTicket(world, second, assignment.date, { number: a.number });
    const details = async (id: number) => (await world.admin.details(id)).data as { isDuplicate: boolean };
    await expect.poll(async () => (await details(b.id)).isDuplicate, SYNC).toBe(true);
    const compared = await world.admin.get(`ticket/duplicate-tickets/${b.id}`);
    expect([compared.status, compared.text.includes(a.number)], compared.text.slice(0, 300)).toEqual([200, true]);

    const rejected = await world.admin.post(`ticket/remove-duplicate-ticket/${b.id}`, { reason: 'QC-1291 duplicate' });
    expect([rejected.status, rejected.text]).toEqual([200, expect.stringContaining('Duplicate ticket rejected.')]);
    expect([hostTicket(b.id).split('|')[0], ticketOnLoad(second.tripId)]).toEqual(['0', 0]);
    await expect.poll(() => driversTicket(b.uuid).decision.toLowerCase(), SYNC).toContain('reject');
    expect((await details(a.id)).isDuplicate).toBe(false);
    expect(queryDriversDb(`SELECT COUNT(*) FROM app.Tickets WHERE TicketUUID = '${b.uuid}' AND HostDecisionReason IS NOT NULL`)).toBe('1');
  });

  test('TREG-03 QC-1291 Regression 3: a rejected ticket is left out of Reports and their totals (POST api/report-definitions/run)', async () => {
    const assignment = await haul(world, 2);
    const kept = await driverTicket(world, assignment.loads[0], assignment.date, { quantity: 7 });
    const rejected = await driverTicket(world, assignment.loads[1], assignment.date, { quantity: 9 });
    const report = async () => {
      const answer = await world.admin.runTicketsReport(assignment.date, assignment.date);
      expect(answer.status, answer.text.slice(0, 500)).toBe(200);
      return answer.data as { Rows: { TicketID: number }[]; GrandTotal: { Tickets: number; TotalsPerUnit: { Quantity: { Total: number }[] } } };
    };
    const before = await report();
    expect((await world.admin.dispatchReject(rejected.id, 'other', 'QC-1291')).status).toBe(200);
    const after = await report();

    const total = (data: Awaited<ReturnType<typeof report>>) => data.GrandTotal.TotalsPerUnit.Quantity.reduce((sum, t) => sum + t.Total, 0);
    const ids = after.Rows.map((r) => r.TicketID);
    expect([ids.includes(kept.id), ids.includes(rejected.id)]).toEqual([true, false]);
    expect(after.GrandTotal.Tickets).toBe(before.GrandTotal.Tickets - 1);
    expect(total(after)).toBeCloseTo(total(before) - 9, 2);
  });
});
