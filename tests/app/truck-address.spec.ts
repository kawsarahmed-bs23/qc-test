import { test, expect } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { canSeedLocalDb, querySingleValue, runSeedScript } from '@utils/localDb';
import { ChangeProposalsApi } from '@api/change-proposals.api';
import { FIELD_REQUIRED, NO_ADDRESS, type TruckAddress } from '@pages/truck-number.page';

const TRUCK = 'E2E QC-1121 Yard Truck';
const YARD: TruckAddress = { name: 'E2E QC-1121 Yard', line1: '1121 Congress Ave', city: 'Austin', state: 'Texas', zip: '78701' };
const CUSTOMER = 'E2E QC-1121 Billing Customer';
const MOVED: TruckAddress = { name: 'E2E QC-1121 New Yard', line1: '1122 Lamar Blvd', city: 'Austin', state: 'Texas', zip: '78703' };

function sqlText(value: string): string {
  return `N'${value.replace(/'/g, "''")}'`;
}

function value(query: string): string | null {
  return querySingleValue(query);
}

function orgId(name: string): number {
  return Number(value(`SELECT MAX(OrganisationID) FROM auth.Organisations WHERE OrganisationName = ${sqlText(name)}`) ?? '0');
}

function yardLinks(truckId: number): string | null {
  return value(
    `SELECT CONCAT(SUM(CASE WHEN oa.IsCurrent = 1 THEN 1 ELSE 0 END), '|', SUM(CASE WHEN oa.IsCurrent = 0 THEN 1 ELSE 0 END), '|', SUM(CASE WHEN a.AddressID IS NULL THEN 1 ELSE 0 END))
     FROM app.OrganisationAddresses oa JOIN app.List_AddressTypes t ON t.AddressTypeID = oa.AddressTypeID_FK AND t.AddressTypeName = N'Yard'
     LEFT JOIN app.Addresses a ON a.AddressID = oa.AddressID_FK
     WHERE oa.OrganisationID_FK = ${truckId} AND oa.Active = 1`,
  );
}

function billingLinks(customerId: number): string | null {
  return value(
    `SELECT CONCAT(SUM(CASE WHEN oa.IsCurrent = 1 THEN 1 ELSE 0 END), '|', SUM(CASE WHEN oa.IsCurrent = 0 THEN 1 ELSE 0 END))
     FROM app.OrganisationAddresses oa JOIN app.List_AddressTypes t ON t.AddressTypeID = oa.AddressTypeID_FK AND t.AddressTypeName = N'Billing'
     WHERE oa.OrganisationID_FK = ${customerId} AND oa.Active = 1`,
  );
}

const EMPTY_LOCATION = {
  organisationLocationName: '',
  organisationLocationAddr1: '',
  organisationLocationAddr2: '',
  organisationLocationCity: '',
  organisationLocationState: '',
  organisationLocationZip: '',
  organisationLocationPhone: '',
};

function currentYardLine1(truckId: number): string | null {
  return value(
    `SELECT a.Address1 FROM app.OrganisationAddresses oa JOIN app.List_AddressTypes t ON t.AddressTypeID = oa.AddressTypeID_FK AND t.AddressTypeName = N'Yard'
     JOIN app.Addresses a ON a.AddressID = oa.AddressID_FK WHERE oa.OrganisationID_FK = ${truckId} AND oa.IsCurrent = 1 AND oa.Active = 1`,
  );
}

function validationErrors(text: string): Record<string, string[]> {
  try {
    return JSON.parse(text)?.validationErrors ?? {};
  } catch {
    return {};
  }
}

function errorsOf(errors: Record<string, string[]>, field: string): string[] {
  const key = Object.keys(errors).find((k) => k.toLowerCase() === field.toLowerCase());
  return key ? errors[key] : [];
}

function removeAll(): void {
  const output = runSeedScript('host-qc1121.remove.sql');
  if (!/REMOVED left=0/.test(output)) throw new Error(`QC-1121 rows are left behind:\n${output}`);
}

test.describe('Truck address is all or nothing, and clearing it on Edit removes it (QC-1121)', { tag: ['@write', '@regression'] }, () => {
  test.describe.configure({ mode: 'serial', timeout: 120_000 });
  test.skip(!canSeedLocalDb(), "Needs the host's local database (local only).");
  test.skip(!env.appAdmin || !env.appApiUrl || !env.appUrl, 'Needs APP_ADMIN_EMAIL / APP_ADMIN_PASSWORD, APP_URL and APP_API_URL.');

  let vendor = '';
  let truckId = 0;

  test.beforeAll(() => {
    removeAll();
    vendor =
      value(
        `SELECT TOP 1 o.OrganisationName FROM auth.Organisations o JOIN auth.RoleTypes r ON r.RoleTypeId = o.RoleTypeIdFk AND r.RoleType = N'Vendor'
         WHERE o.IsActive = 1 AND o.OrganisationName NOT LIKE N'E2E %'
           AND (SELECT COUNT(*) FROM auth.Organisations d WHERE d.OrganisationName = o.OrganisationName) = 1
         ORDER BY o.OrganisationID`,
      ) ?? '';
    expect(vendor, 'an active Vendor to put the truck under').not.toBe('');
  });

  test.afterAll(() => {
    removeAll();
  });

  test('TADDR-01 Edit Truck with every address box emptied and State blank saves, removes the address, and the list and Edit show none', async ({
    hostTruckFormPage,
    hostTrucksListPage,
  }) => {
    await hostTruckFormPage.open();
    await hostTruckFormPage.fill({ vendor, name: TRUCK, address: YARD });
    const created = await hostTruckFormPage.submit();
    expect(created.status, created.text).toBe(201);
    truckId = orgId(TRUCK);
    expect(truckId).toBeGreaterThan(0);
    expect(yardLinks(truckId), 'current|superseded|missing address rows').toBe('1|0|0');
    await hostTrucksListPage.open(TRUCK);
    await hostTrucksListPage.expectAddress(truckId, new RegExp(YARD.line1));

    await hostTruckFormPage.open(truckId);
    await hostTruckFormPage.expectAddress(YARD);
    await hostTruckFormPage.clearAddress();
    const saved = await hostTruckFormPage.submit();
    expect(saved.status, saved.text).toBe(200);
    await hostTruckFormPage.toasts.expectSuccess('Truck updated successfully!');
    expect(yardLinks(truckId), 'the Yard link is closed and its address row is kept').toBe('0|1|0');

    await hostTrucksListPage.open(TRUCK);
    await hostTrucksListPage.expectAddress(truckId, NO_ADDRESS);
    await hostTruckFormPage.open(truckId);
    await hostTruckFormPage.expectNoAddress();
  });

  test('TADDR-02 a part-filled address on Edit is still blocked on the screen and refused by the API with a 400 per field', async ({
    hostTruckFormPage,
    page,
    playwright,
  }) => {
    expect(truckId, 'TADDR-01 made the truck').toBeGreaterThan(0);
    await hostTruckFormPage.open(truckId);
    await hostTruckFormPage.city.fill(YARD.city);
    await hostTruckFormPage.zip.fill(YARD.zip);
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/api/organisation/truck-edit')) posts++;
    });
    await hostTruckFormPage.save.click();
    await expect(hostTruckFormPage.errorUnder(hostTruckFormPage.address1)).toHaveText(FIELD_REQUIRED);
    await expect(hostTruckFormPage.errorUnder(hostTruckFormPage.state)).toHaveText(FIELD_REQUIRED);
    expect(posts, 'nothing is sent').toBe(0);

    const context = await playwright.request.newContext({ ignoreHTTPSErrors: env.ignoreHttpsErrors });
    try {
      const admin = new ChangeProposalsApi(context);
      await admin.signIn(env.appAdmin!.email, env.appAdmin!.password);
      const model = (await admin.truckEditModel('organisation', truckId)).data!;
      const location = {
        ...(model.location as Record<string, unknown>),
        organisationLocationName: '',
        organisationLocationAddr1: '',
        organisationLocationAddr2: '',
        organisationLocationCity: YARD.city,
        organisationLocationState: '',
        organisationLocationZip: YARD.zip,
        organisationLocationPhone: '',
      };
      const refused = await admin.saveTruckEdit('organisation', { ...model, location });
      expect(refused.status, refused.text).toBe(400);
      const errors = validationErrors(refused.text);
      for (const field of ['OrganisationLocationAddr1', 'OrganisationLocationState']) {
        expect(errorsOf(errors, `Location.${field}`), `${field} in ${JSON.stringify(errors)}`).not.toHaveLength(0);
      }
      expect(errorsOf(errors, 'Location.OrganisationLocationCity')).toHaveLength(0);
    } finally {
      await context.dispose();
    }
    expect(yardLinks(truckId), 'the refused save changed nothing').toBe('0|1|0');
  });

  test('TADDR-03 after the address was removed, Edit with a full address gives the truck an address again', async ({
    hostTruckFormPage,
    hostTrucksListPage,
  }) => {
    expect(truckId, 'TADDR-01 made the truck').toBeGreaterThan(0);
    await hostTruckFormPage.open(truckId);
    await hostTruckFormPage.fillAddress(MOVED);
    const saved = await hostTruckFormPage.submit();
    expect(saved.status, saved.text).toBe(200);
    expect(yardLinks(truckId)).toBe('1|1|0');
    expect(currentYardLine1(truckId)).toBe(MOVED.line1);

    await hostTrucksListPage.open(TRUCK);
    await hostTrucksListPage.expectAddress(truckId, new RegExp(MOVED.line1));
    await hostTruckFormPage.open(truckId);
    await hostTruckFormPage.expectAddress(MOVED);
  });
  test('TADDR-04 Edit Customer with every address box emptied removes its Billing address instead of saving a blank one named Main', async ({
    playwright,
  }) => {
    const context = await playwright.request.newContext({ ignoreHTTPSErrors: env.ignoreHttpsErrors });
    try {
      const admin = new ChangeProposalsApi(context);
      await admin.signIn(env.appAdmin!.email, env.appAdmin!.password);
      const blank = (await admin.customerCreateModel()).data!;
      const created = await admin.saveCustomerCreate({
        ...blank,
        organisationName: CUSTOMER,
        location: {
          ...((blank.location as Record<string, unknown>) ?? {}),
          ...EMPTY_LOCATION,
          organisationLocationAddr1: YARD.line1,
          organisationLocationCity: YARD.city,
          organisationLocationState: 'TX',
          organisationLocationZip: YARD.zip,
        },
      });
      expect(created.status, created.text).toBe(201);
      const customerId = orgId(CUSTOMER);
      expect(customerId).toBeGreaterThan(0);
      expect(billingLinks(customerId), 'current|superseded Billing links').toBe('1|0');

      const model = (await admin.customerEditModel(customerId)).data!;
      expect((model.location as Record<string, unknown>).organisationLocationAddr1).toBe(YARD.line1);
      const saved = await admin.saveCustomerEdit({ ...model, location: { ...(model.location as Record<string, unknown>), ...EMPTY_LOCATION } });
      expect(saved.status, saved.text).toBe(200);
      expect(billingLinks(customerId), 'the Billing link is closed').toBe('0|1');

      const reloaded = (await admin.customerEditModel(customerId)).data!;
      const location = (reloaded.location ?? {}) as Record<string, unknown>;
      for (const field of Object.keys(EMPTY_LOCATION)) expect(location[field] ?? '', field).toBe('');
    } finally {
      await context.dispose();
    }
  });
});
