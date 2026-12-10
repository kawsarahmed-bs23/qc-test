import { test, expect } from '@fixtures/pageFixtures';
import { canSeedLocalDb, querySingleValue, runSeedScript } from '@utils/localDb';

const APP_ZONE = 'America/Chicago';

// The newest messaged driver with none of the app activity QC-1190 counts: no inbound in-app message, and no trip
// or ticket sent from the Driver App. Their legacy login does not count for a linked driver.
const NO_APP_ACTIVITY_DRIVER = [
  'SELECT TOP 1 m.DriverUserID_FK FROM app.Messages m',
  'WHERE m.Active = 1 AND m.DriverUserID_FK IS NOT NULL',
  'AND NOT EXISTS (SELECT 1 FROM app.Messages i WHERE i.Active = 1 AND i.DriverUserID_FK = m.DriverUserID_FK AND i.Direction = 10 AND i.Channel = 20)',
  'AND NOT EXISTS (SELECT 1 FROM app.Trips t JOIN app.OrderAssignments a ON a.OrderAssignmentID = t.OrderAssignmentID_FK',
  '  LEFT JOIN app.Tickets k ON k.TripID_FK = t.TripID',
  '  WHERE a.DriverUserID_FK = m.DriverUserID_FK AND (t.StartedDeviceID IS NOT NULL OR k.DeviceID IS NOT NULL))',
  'ORDER BY m.Created DESC',
].join(' ');

function appToday(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: APP_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const part = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${part('month')}/${part('day')}/${part('year')}`;
}

function parseSeededDriver(output: string): string {
  const match = output.match(/SEED message=\d+;driver=([^;\s]+)/);
  if (!match) {
    throw new Error(`The app-activity seed did not report its driver:\n${output}`);
  }
  return match[1];
}

test.describe('Comms right panel shows app activity, not login (QC-1191)', { tag: ['@regression'] }, () => {
  test.describe.configure({ mode: 'serial' });
  test.skip(!canSeedLocalDb(), 'Needs the local database (LOCAL_SQL_SERVER / LOCAL_SQL_DATABASE) to pick and seed drivers.');

  test('APPACT-01 a driver who has not used the app reads "No app activity yet", never "Last login"', async ({ commsPage }) => {
    const driverUserId = querySingleValue(NO_APP_ACTIVITY_DRIVER);
    expect(driverUserId, 'a driver with a message to open and no app activity').toBeTruthy();

    await commsPage.open(driverUserId!);

    await expect(commsPage.driverAppStatus()).toBeVisible({ timeout: 30_000 });
    await expect(commsPage.driverAppStatus()).toHaveText('No app activity yet');
    await expect(commsPage.loginWording()).toHaveCount(0);
  });

  test('APPACT-02 a linked driver who just sent an in-app message reads "Last app activity" with today\'s time', { tag: ['@write'] }, async ({ commsPage }) => {
    const driverUserId = parseSeededDriver(runSeedScript('comms-app-activity-qc1191.apply.sql'));
    try {
      await commsPage.open(driverUserId);

      await expect(commsPage.driverAppStatus()).toBeVisible({ timeout: 30_000 });
      await expect(commsPage.driverAppStatus()).toHaveText(new RegExp(`^\\s*Last app activity ${appToday().replace(/\//g, '\\/')} \\d{2}:\\d{2}(AM|PM)\\s*$`));
      await expect(commsPage.driverAppStatus()).not.toHaveClass(/info-value--warn/);
      await expect(commsPage.loginWording()).toHaveCount(0);
    } finally {
      runSeedScript('comms-app-activity-qc1191.remove.sql');
    }
  });
});
