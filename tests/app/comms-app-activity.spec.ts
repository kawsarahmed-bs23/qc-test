import { test, expect } from '@fixtures/pageFixtures';
import { CommsPage } from '@pages/app.page';
import { canSeedLocalDb, querySingleValue } from '@utils/localDb';

const APP_DATE_TIME = '\\d{2}/\\d{2}/\\d{4} \\d{2}:\\d{2}(AM|PM)';

test.describe('Comms right panel shows app activity, not login (QC-1191)', { tag: ['@regression'] }, () => {
  test.skip(!canSeedLocalDb(), 'Needs the local database (LOCAL_SQL_SERVER / LOCAL_SQL_DATABASE) to find a driver with a thread.');

  test('APPACT-01 the Driver app row says "Last app activity {time}" or "No app activity yet", never "Last login"', async ({ page }) => {
    const driverUserId = querySingleValue(
      'SELECT TOP 1 DriverUserID_FK FROM app.Messages WHERE Active = 1 AND DriverUserID_FK IS NOT NULL ORDER BY Created DESC'
    );
    expect(driverUserId, 'a driver with a message to open').toBeTruthy();

    await new CommsPage(page).open(driverUserId!);

    const row = page.locator('.info-row', { has: page.locator('.info-label', { hasText: 'Driver app' }) }).locator('.info-value');
    await expect(row).toBeVisible({ timeout: 30_000 });
    await expect(row).toHaveText(new RegExp(`^\\s*(Last app activity ${APP_DATE_TIME}|No app activity yet)\\s*$`));
    await expect(page.getByText(/Last login|Never logged in/)).toHaveCount(0);
  });
});
