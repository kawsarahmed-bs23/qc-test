import { expect, type Locator, type Page } from '@playwright/test';
import { BasePage } from './base.page';

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

function intersects(a: Box, b: Box): boolean {
  return Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
}

export class CommsThreadHeaderPage extends BasePage {
  protected readonly path = '/#/dispatch/comms';
  readonly header: Locator;
  readonly identity: Locator;
  readonly avatar: Locator;
  readonly driverName: Locator;
  readonly driverMeta: Locator;
  readonly actions: Locator;
  readonly statusBadge: Locator;
  readonly askAvailability: Locator;

  constructor(page: Page) {
    super(page);
    this.header = page.locator('.thread-header');
    this.identity = this.header.locator('> div').first();
    this.avatar = this.header.locator('.driver-avatar');
    this.driverName = this.header.locator('.thread-driver-name');
    this.driverMeta = this.header.locator('.thread-driver-meta');
    this.actions = this.header.locator('> div').last();
    this.statusBadge = this.header.locator('.thread-status-badge');
    this.askAvailability = page.getByTestId('ask-availability');
  }

  async open(driverUserId: string, date: string): Promise<void> {
    await this.page.goto(`${this.path}?driverId=${encodeURIComponent(driverUserId)}&date=${date}`);
    await expect(this.driverName).toBeVisible();
    await expect(this.askAvailability).toBeVisible();
  }

  async assertNothingOverlaps(): Promise<void> {
    const boxes = await this.header.evaluate((header) => {
      const box = (el: Element | null): Box | null => {
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom };
      };
      const identity = header.children[0];
      const actions = header.children[header.children.length - 1];
      const texts = Array.from(identity.querySelectorAll('.driver-avatar, .thread-driver-name, .thread-driver-meta span')).map(box) as Box[];
      const controls = Array.from(actions.querySelectorAll('.thread-status-badge, button')).map(box) as Box[];
      return { texts, controls, identity: box(identity)!, header: box(header)! };
    });
    expect(boxes.texts.length, 'the driver block has its avatar, name and details').toBeGreaterThanOrEqual(3);
    expect(boxes.controls.length, 'the header has its badge and buttons').toBeGreaterThanOrEqual(3);
    for (const [i, text] of boxes.texts.entries()) {
      for (const [j, control] of boxes.controls.entries()) {
        expect(intersects(text, control), `driver detail ${i} does not sit under header control ${j}`).toBe(false);
      }
      expect(text.right, `driver detail ${i} stays inside the header`).toBeLessThanOrEqual(boxes.header.right + 1);
    }
    expect(boxes.identity.right - boxes.identity.left, 'the driver block keeps a readable width').toBeGreaterThanOrEqual(200);
  }

  async assertNameOnOneLine(): Promise<void> {
    const lines = await this.driverName.evaluate((el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      return new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top))).size;
    });
    expect(lines, 'the driver name is on one line').toBeLessThanOrEqual(1);
  }

  async assertAskAvailabilityArrowAfterLabel(): Promise<void> {
    const order = await this.askAvailability.evaluate((button) => {
      const icons = Array.from(button.querySelectorAll('mat-icon'));
      const label = button.querySelector('.mdc-button__label');
      const arrow = icons.find((i) => i.textContent?.trim() === 'arrow_drop_down');
      const calendar = icons.find((i) => i.textContent?.trim() === 'event_available');
      const r = (el: Element | null | undefined) => el?.getBoundingClientRect() ?? null;
      return { label: r(label), arrow: r(arrow), calendar: r(calendar) };
    });
    expect(order.arrow && order.label && order.calendar, 'the button has both icons and a label').toBeTruthy();
    expect(order.arrow!.left, 'the dropdown arrow is after the label').toBeGreaterThanOrEqual(order.label!.right - 1);
    expect(intersects(order.arrow!, order.calendar!), 'the dropdown arrow does not sit on the calendar icon').toBe(false);
  }

  async screenshot(name: string, outputPath: string): Promise<string> {
    await this.page.screenshot({ path: outputPath });
    this.log.info(`Saved ${name} to ${outputPath}`);
    return outputPath;
  }
}
