// QC-888: Admin > Users and Vendor > Users edit show the user's EULA status. There is no reset since QC-1282 (D140): a
// rejection never blocks sign-in, and the next acceptance clears it. Local only: every user is an e2e.qc888.*@quarryconnect.test throwaway seeded by seed/host-qc888-user.apply.sql
// (and seed/identity-qc888-user.apply.sql for the users who sign in) and removed by host-qc888.remove.sql /
// identity-qc888.remove.sql, with their EULA signatures and the auth.AuditChanges rows a reject writes.
// Admin > Users runs as a throwaway host admin of organisation 30 (two-step on), not the shared app admin; Vendor > Users
// runs as a throwaway vendor of organisation 34 (TV), whose driver sits under TV's truck 38, because the local vendor
// login has no host user.
import { test, expect } from '@fixtures/pageFixtures';
import { env } from '@config/env.config';
import { canSeedLocalDb, canUseIdentityDb } from '@utils/localDb';
import {
  AppUserSession,
  HOST_ORGANISATION_ID,
  VENDOR_ORGANISATION_ID,
  VENDOR_TRUCK_ORGANISATION_ID,
  appDateTime,
  eulaDbState,
  remainingQc888Rows,
  removeQc888Users,
  seedQc888User,
  type Qc888User,
} from '@pages/user-eula.page';

const REJECTED_ON = new Date(Date.UTC(2026, 9, 1, 15, 30, 0));
const ACCEPTED_ON = new Date(Date.UTC(2026, 9, 2, 19, 5, 0));
const DRIVER_REJECTED_ON = new Date(Date.UTC(2026, 9, 3, 4, 45, 0));
const DISPLAY_FORMAT = /^\d{2}\/\d{2}\/\d{4} \d{2}:\d{2}(AM|PM)$/;

function minutesBetween(from: Date, to: Date): RegExp {
  const shown = new Set<string>();
  for (let t = from.getTime() - 60_000; t <= to.getTime() + 60_000; t += 30_000) {
    shown.add(appDateTime(new Date(t)));
  }
  return new RegExp(`(${[...shown].map((s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')).join('|')})`);
}

test.describe('User Edit EULA status (QC-888, QC-1282)', { tag: ['@write', '@regression'] }, () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(
    !canSeedLocalDb() || !canUseIdentityDb() || !env.admin || !env.appApiUrl || !env.appTimeZone,
    "Needs the host's and Identity's local databases, ADMIN_EMAIL / ADMIN_PASSWORD for the throwaway users, APP_API_URL and APP_TIME_ZONE.",
  );

  let admin: Qc888User;
  let rejected: Qc888User;
  let accepted: Qc888User;
  let pending: Qc888User;
  let vendor: Qc888User;
  let vendorDriver: Qc888User;
  let signer: Qc888User;
  let rejecter: Qc888User;
  let adminSession: AppUserSession;

  test.beforeAll(async ({ browser }) => {
    removeQc888Users();
    admin = seedQc888User({ name: 'admin', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'accepted', eulaOnUtc: ACCEPTED_ON, canSignIn: true });
    rejected = seedQc888User({ name: 'rejected', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'rejected', eulaOnUtc: REJECTED_ON });
    accepted = seedQc888User({ name: 'accepted', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'accepted', eulaOnUtc: ACCEPTED_ON });
    pending = seedQc888User({ name: 'pending', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none' });
    vendor = seedQc888User({
      name: 'vendor',
      role: 'Vendor',
      organisationId: VENDOR_ORGANISATION_ID,
      eula: 'accepted',
      eulaOnUtc: ACCEPTED_ON,
      canSignIn: true,
    });
    vendorDriver = seedQc888User({
      name: 'vendor-driver',
      role: 'Driver',
      organisationId: VENDOR_TRUCK_ORGANISATION_ID,
      eula: 'rejected',
      eulaOnUtc: DRIVER_REJECTED_ON,
    });
    signer = seedQc888User({ name: 'signer', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'rejected', eulaOnUtc: REJECTED_ON, canSignIn: true });
    rejecter = seedQc888User({ name: 'rejecter', role: 'Admin', organisationId: HOST_ORGANISATION_ID, eula: 'none', canSignIn: true });

    adminSession = await AppUserSession.signIn(browser, admin.signIn!);
    await adminSession.expectSignedIn();
  });

  test.afterAll(async () => {
    await adminSession?.close();
    removeQc888Users();
    expect(remainingQc888Rows(), 'no e2e.qc888 host users or EULA signatures are left').toBe(0);
  });

  test('EULA-01 Admin > Users edit of a user who rejected the EULA shows "Rejected on <date>" in MM/dd/yyyy hh:mmtt and no reset button', async ({
    userEulaApi,
  }) => {
    const edit = adminSession.adminUserEdit;
    await edit.open(rejected.userId);
    await edit.eula.expectRejected(appDateTime(REJECTED_ON));

    await userEulaApi.useTokenOf(adminSession.page);
    const status = await userEulaApi.eulaStatus('manageusers', rejected.userId);
    expect(status).toEqual({ status: 'rejected', statusDate: appDateTime(REJECTED_ON) });
    expect(status.statusDate).toMatch(DISPLAY_FORMAT);
  });

  test('EULA-02 Admin > Users edit of a user who signed the latest EULA shows "Accepted on <date>"', async ({ userEulaApi }) => {
    const edit = adminSession.adminUserEdit;
    await edit.open(accepted.userId);
    await edit.eula.expectAccepted(appDateTime(ACCEPTED_ON));

    await userEulaApi.useTokenOf(adminSession.page);
    expect(await userEulaApi.eulaStatus('manageusers', accepted.userId)).toEqual({ status: 'accepted', statusDate: appDateTime(ACCEPTED_ON) });
  });

  test('EULA-03 Admin > Users edit of a user with neither shows "Not yet accepted" and no button, and the create page shows no EULA row', async ({
    userEulaApi,
  }) => {
    const edit = adminSession.adminUserEdit;
    await edit.open(pending.userId);
    await edit.eula.expectNotYetAccepted();

    await userEulaApi.useTokenOf(adminSession.page);
    expect(await userEulaApi.eulaStatus('manageusers', pending.userId)).toEqual({ status: 'not-accepted', statusDate: null });

    await edit.open();
    await edit.eula.expectAbsent();
  });

  test("EULA-06 Vendor > Users edit of a driver under the vendor's truck shows the status with no reset button", async ({ browser, userEulaApi }) => {
    const session = await AppUserSession.signIn(browser, vendor.signIn!);
    try {
      await session.expectSignedIn();
      const edit = session.vendorUserEdit;

      await edit.open(vendorDriver.userId);
      await edit.eula.expectRejected(appDateTime(DRIVER_REJECTED_ON));

      await userEulaApi.useTokenOf(session.page);
      expect(await userEulaApi.eulaStatus('vendor', vendorDriver.userId)).toEqual({ status: 'rejected', statusDate: appDateTime(DRIVER_REJECTED_ON) });

      await edit.open();
      await edit.eula.expectAbsent();
    } finally {
      await session.close();
    }
  });

  test('EULA-07 a user who rejected the EULA can still sign in, lands on the agreement, and accepting clears the rejection and shows Accepted', async ({
    browser,
  }) => {
    expect(eulaDbState(signer.userId)).toMatchObject({ rejected: true, signatures: 0 });

    const started = new Date();
    const session = await AppUserSession.signIn(browser, signer.signIn!);
    try {
      await session.agreement.expectVisible();
      await session.agreement.acceptAgreement();
    } finally {
      await session.close();
    }
    const finished = new Date();

    expect(eulaDbState(signer.userId)).toMatchObject({ rejected: false, rejectedOn: null, signatures: 1 });
    await adminSession.adminUserEdit.open(signer.userId);
    await adminSession.adminUserEdit.eula.expectAccepted(minutesBetween(started, finished));
  });

  test('EULA-08 rejecting the agreement at sign-in stamps RejectedEULAOn in UTC with one audit row, Admin > Users shows "Rejected on <that time>", and the user is signed out', async ({
    browser,
  }) => {
    expect(eulaDbState(rejecter.userId)).toEqual({ rejected: false, rejectedOn: null, signatures: 0, audits: 0 });

    const started = new Date();
    const session = await AppUserSession.signIn(browser, rejecter.signIn!);
    try {
      await session.agreement.expectVisible();
      await session.agreement.rejectAgreement();
      const finished = new Date();

      const state = eulaDbState(rejecter.userId);
      expect(state).toMatchObject({ rejected: true, signatures: 0, audits: 1 });
      const rejectedOn = new Date(`${state.rejectedOn!.replace(' ', 'T')}Z`);
      expect(rejectedOn.getTime(), 'RejectedEULAOn is the UTC time of the reject').toBeGreaterThanOrEqual(started.getTime() - 120_000);
      expect(rejectedOn.getTime(), 'RejectedEULAOn is the UTC time of the reject').toBeLessThanOrEqual(finished.getTime() + 120_000);

      const edit = adminSession.adminUserEdit;
      await edit.open(rejecter.userId);
      await edit.eula.expectRejected(appDateTime(rejectedOn));

      await session.expectSignedOut();
    } finally {
      await session.close();
    }
  });
});
