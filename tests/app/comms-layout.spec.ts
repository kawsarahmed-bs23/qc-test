import { test, expect } from '@fixtures/pageFixtures';
import { canSeedLocalDb, querySingleValue } from '@utils/localDb';

const WIDTHS = [1298, 1366, 1440, 1536, 1920];

function pickThread(): { date: string; driverId: string } {
  const row = querySingleValue(`SELECT TOP 1 CONVERT(varchar(10), a.AssignmentDate, 23) + '|' + CAST(a.DriverUserID_FK AS nvarchar(50))
    FROM app.OrderAssignments a JOIN auth.Users u ON u.Id = a.DriverUserID_FK
    WHERE a.Active = 1 AND u.IsActive = 1 AND ISNULL(u.PhoneNumber, '') <> ''
    ORDER BY a.AssignmentDate DESC, a.OrderAssignmentID DESC`);
  if (!row) throw new Error('QC-1151 needs an active driver with a phone and an assignment.');
  const [date, driverId] = row.split('|');
  return { date, driverId };
}

test.describe('Comms thread header does not overlap the driver details (QC-1151)', { tag: ['@regression'] }, () => {
  test.skip(!canSeedLocalDb(), 'Needs the local database (LOCAL_SQL_SERVER / LOCAL_SQL_DATABASE) to find a driver with an assignment.');

  for (const width of WIDTHS) {
    test(`CLAYOUT-0${WIDTHS.indexOf(width) + 1} at ${width}px the driver block and the header buttons do not overlap`, async ({
      page,
      commsThreadHeaderPage,
    }) => {
      const { date, driverId } = pickThread();
      await page.setViewportSize({ width, height: 777 });
      await commsThreadHeaderPage.open(driverId, date);
      await expect(page).toHaveURL(new RegExp(`driverId=${driverId}`));
      await commsThreadHeaderPage.assertNothingOverlaps();
      await commsThreadHeaderPage.assertNameOnOneLine();
      await commsThreadHeaderPage.assertAskAvailabilityArrowAfterLabel();
      const file = test.info().outputPath(`thread-header-${width}.png`);
      await commsThreadHeaderPage.screenshot(`thread-header-${width}`, file);
      await test.info().attach(`thread-header-${width}`, { path: file, contentType: 'image/png' });
    });
  }
});
