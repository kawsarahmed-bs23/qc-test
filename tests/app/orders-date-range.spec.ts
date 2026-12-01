import { test, expect } from '@fixtures/pageFixtures';
import { canSeedLocalDb, querySingleValue } from '@utils/localDb';

const LONG_FROM = new Date(2026, 10, 27);
const LONG_TO = new Date(2026, 11, 31);
const RANGE_FROM = new Date(2026, 7, 15);
const RANGE_TO = new Date(2026, 7, 31);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

interface ExpectedRow {
  orderId: number;
  dateText: string;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function shortDate(iso: string): string {
  const [, month, day] = iso.split('-').map(Number);
  return `${SHORT_MONTHS[month - 1]} ${day}`;
}

function expectedRows(from: string, to: string): ExpectedRow[] {
  const raw = querySingleValue(
    `SET NOCOUNT ON; SELECT STRING_AGG(CONCAT(OrderID, '|', CONVERT(char(10), OrderStartDate, 23), '|', ISNULL(CONVERT(char(10), OrderEndDate, 23), '')), ';') ` +
      `FROM app.Orders WHERE Active = 1 AND COALESCE(OrderEndDate, OrderStartDate) >= '${from}' AND OrderStartDate <= '${to}'`,
  );
  return (raw ?? '')
    .split(';')
    .filter(Boolean)
    .map((entry) => {
      const [id, start, end] = entry.split('|');
      const dateText = end && end !== start ? `${shortDate(start)} – ${shortDate(end)}` : shortDate(start);
      return { orderId: Number(id), dateText };
    })
    .sort((a, b) => a.orderId - b.orderId);
}

test.describe('Dispatch Orders From and To dates (QC-1098)', { tag: ['@regression'] }, () => {
  for (const { id, width } of [
    { id: 'ORDDATE-01', width: 1490 },
    { id: 'ORDDATE-02', width: 1100 },
  ]) {
    test(`${id} at ${width}px wide the From and To fields show the whole date, year included`, async ({ page, dispatchOrdersPage }) => {
      await page.setViewportSize({ width, height: 900 });
      await dispatchOrdersPage.open();
      await dispatchOrdersPage.filterRange(LONG_FROM, LONG_TO);
      await dispatchOrdersPage.expectRangeInputs(LONG_FROM, LONG_TO);

      for (const m of await dispatchOrdersPage.dateInputOverflow()) {
        expect.soft(m.scrollWidth, `${m.field} "${m.value}" fits its input: ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.clientWidth);
      }
    });
  }

  for (const { id, timezoneId } of [
    { id: 'ORDDATE-03', timezoneId: 'America/Chicago' },
    { id: 'ORDDATE-04', timezoneId: 'Asia/Dhaka' },
  ]) {
    test.describe(`in ${timezoneId}`, () => {
      test.use({ timezoneId });

      test(`${id} a typed range is sent as plain dates, keeps its values, loads the Customer list and shows exactly the overlapping orders with their own dates`, async ({
        dispatchOrdersPage,
      }) => {
        test.skip(!canSeedLocalDb(), 'Needs the local database to know which orders overlap the range.');
        await dispatchOrdersPage.open();

        const result = await dispatchOrdersPage.filterRange(RANGE_FROM, RANGE_TO);

        expect(result.searchFromDate, 'searchFromDate sent to api/order/list').toBe('2026-08-15');
        expect(result.searchToDate, 'searchToDate sent to api/order/list').toBe('2026-08-31');
        await dispatchOrdersPage.expectRangeInputs(RANGE_FROM, RANGE_TO);
        await dispatchOrdersPage.expectRangeCaption(RANGE_FROM, RANGE_TO);

        expect(result.customerListStatuses.length, 'the Customer list reloads for the new range').toBeGreaterThan(0);
        expect(result.customerListStatuses, `every Customer list request succeeds: ${result.customerListQueries.join(' ')}`).toEqual(
          result.customerListStatuses.map(() => 200),
        );
        for (const query of result.customerListQueries) {
          const params = new URLSearchParams(query);
          expect(params.get('from') ?? '', `Customer list from in ${query}`).toMatch(ISO_DATE);
          expect(params.get('to') ?? '', `Customer list to in ${query}`).toMatch(ISO_DATE);
        }
        await expect(dispatchOrdersPage.errorToast).toHaveCount(0);

        const expected = expectedRows('2026-08-15', '2026-08-31');
        expect(expected.length, 'the local data has orders in the range').toBeGreaterThan(0);

        const ids = await dispatchOrdersPage.orderIds();
        const texts = await dispatchOrdersPage.dateTexts();
        const shown = ids.map((orderId, i) => ({ orderId, dateText: texts[i] })).sort((a, b) => a.orderId - b.orderId);
        expect(shown).toEqual(expected);
      });
    });
  }
});
