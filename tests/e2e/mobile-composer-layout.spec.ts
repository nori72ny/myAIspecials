import { expect, test, type Page } from '@playwright/test';

async function scrollViewportBottom(page: Page): Promise<number> {
  const scrollViewport = page.locator('.origin-app main > div.min-h-0.flex-1.overflow-y-auto').first();
  const box = await scrollViewport.boundingBox();
  if (!box) throw new Error('Mobile scroll viewport is not measurable.');
  return box.y + box.height;
}

async function scrollViewportBottomPadding(page: Page): Promise<number> {
  const scrollViewport = page.locator('.origin-app main > div.min-h-0.flex-1.overflow-y-auto').first();
  return scrollViewport.evaluate((element) => {
    const value = Number.parseFloat(getComputedStyle(element).paddingBottom);
    return Number.isFinite(value) ? value : 0;
  });
}

async function bottomSafeAreaInset(page: Page): Promise<number> {
  return page.evaluate(() => {
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;pointer-events:none;padding-bottom:env(safe-area-inset-bottom, 0px)';
    document.body.appendChild(probe);
    const inset = Number.parseFloat(getComputedStyle(probe).paddingBottom) || 0;
    probe.remove();
    return inset;
  });
}

// The home composer's frame never sits closer than this to the scroll
// viewport's bottom edge: its bottom padding is
// max(24px, env(safe-area-inset-bottom, 0px)), so the frame clears the
// Android gesture bar in standalone PWAs where env() resolves to 0
// (owner report, 2026-11-16). Larger real insets still win via max().
const COMPOSER_BOTTOM_FLOOR_PX = 24;

test.describe('mobile composer layout', () => {
  test('keeps the first-screen composer low, wide, and visually quiet at 390px', async ({ page }) => {
    const viewport = { width: 390, height: 844 };
    await page.setViewportSize(viewport);
    await page.goto('/');
    const safeAreaBottom = await bottomSafeAreaInset(page);
    const scrollBottom = await scrollViewportBottom(page);
    const bottomOffset = Math.max(COMPOSER_BOTTOM_FLOOR_PX, safeAreaBottom) + await scrollViewportBottomPadding(page);

    const composer = page.locator('.origin-composer');
    const input = page.getByTestId('origin-home-request');
    const add = page.getByTestId('origin-add-menu-toggle');
    const send = page.getByTestId('start-request-button');

    await expect(input).toBeVisible();
    await expect(add).toBeVisible();
    await expect(send).toBeVisible();

    const composerBox = await composer.boundingBox();
    const inputBox = await input.boundingBox();
    const addBox = await add.boundingBox();
    const sendBox = await send.boundingBox();

    expect(composerBox).not.toBeNull();
    expect(inputBox).not.toBeNull();
    expect(addBox).not.toBeNull();
    expect(sendBox).not.toBeNull();

    expect(composerBox!.width).toBeGreaterThanOrEqual(360);
    // Two-row contract (top-screen simplification spec §1,
    // 2026-11-29): the input owns the full width of its row (the
    // old single-row allowance of composer-140px, which let the
    // rail squeeze the text area, is retired), and the bar stacks
    // input + gap + the 44px action rail + padding + border, so
    // its height band is derived from those parts, not from the
    // single-row cap of 84px.
    expect(inputBox!.width).toBeGreaterThanOrEqual(composerBox!.width - 28);
    expect(composerBox!.height).toBeGreaterThanOrEqual(100);
    expect(composerBox!.height).toBeLessThanOrEqual(136);
    expect(composerBox!.y + composerBox!.height).toBeGreaterThanOrEqual(scrollBottom - bottomOffset - 1);
    expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(scrollBottom - bottomOffset + 1);
    // Two-row placement: the input row comes first; the action rail
    // below it carries the conversation entry / add menu on the left
    // and the send action on the right, on one shared baseline.
    expect(inputBox!.x).toBeLessThanOrEqual(addBox!.x);
    expect(addBox!.x).toBeLessThan(sendBox!.x);
    expect(addBox!.y).toBeGreaterThanOrEqual(inputBox!.y + inputBox!.height - 1);
    expect(sendBox!.y).toBeGreaterThanOrEqual(inputBox!.y + inputBox!.height - 1);
    const addBottom = addBox!.y + addBox!.height;
    const sendBottom = sendBox!.y + sendBox!.height;
    expect(Math.abs(addBottom - sendBottom)).toBeLessThanOrEqual(2);
    expect(addBox!.width).toBeGreaterThanOrEqual(44);
    expect(addBox!.height).toBeGreaterThanOrEqual(44);
    expect(sendBox!.width).toBeGreaterThanOrEqual(44);
    expect(sendBox!.height).toBeGreaterThanOrEqual(44);
    // The rail's first control (the conversation entry when voice is
    // available, otherwise the add menu) starts within the frame's
    // padding, and the send action ends within it.
    const entry = page.getByTestId('voice-conversation-start');
    const firstRailBox = (await entry.count()) > 0 ? await entry.boundingBox() : addBox;
    expect(firstRailBox).not.toBeNull();
    expect(firstRailBox!.x - composerBox!.x).toBeLessThanOrEqual(14);
    expect((composerBox!.x + composerBox!.width) - (sendBox!.x + sendBox!.width)).toBeLessThanOrEqual(14);

    await input.focus();
    const focusedStyle = await composer.evaluate((element) => {
      const style = getComputedStyle(element);
      return {
        borderWidth: style.borderTopWidth,
        boxShadow: style.boxShadow,
      };
    });
    expect(focusedStyle.borderWidth).toBe('1px');
    expect(focusedStyle.boxShadow).not.toContain('0px 0px 0px 3px');

    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  });

  test('preserves typing width and touch targets at 320px', async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 568 });
    await page.goto('/');
    const safeAreaBottom = await bottomSafeAreaInset(page);
    const scrollBottom = await scrollViewportBottom(page);
    const bottomOffset = Math.max(COMPOSER_BOTTOM_FLOOR_PX, safeAreaBottom) + await scrollViewportBottomPadding(page);

    const composer = page.locator('.origin-composer');
    const input = page.getByTestId('origin-home-request');
    const add = page.getByTestId('origin-add-menu-toggle');
    const send = page.getByTestId('start-request-button');
    await expect(input).toBeVisible();

    const composerBox = await composer.boundingBox();
    const inputBox = await input.boundingBox();
    const addBox = await add.boundingBox();
    const sendBox = await send.boundingBox();

    expect(composerBox?.width).toBeGreaterThanOrEqual(290);
    expect(inputBox && composerBox ? inputBox.width >= composerBox.width - 140 : false).toBe(true);
    expect(addBox?.width).toBeGreaterThanOrEqual(44);
    expect(sendBox?.width).toBeGreaterThanOrEqual(44);
    expect(composerBox!.y + composerBox!.height).toBeGreaterThanOrEqual(scrollBottom - bottomOffset - 1);
    expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(scrollBottom - bottomOffset + 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    // Claude re-inspection 8.4/10 (2026-12-17): "fits" and "fully
    // visible" are different claims. All four chips — bottom edge
    // included — must be inside the viewport and clear of the
    // notice card and composer, with 44px touch targets intact,
    // and the notice card itself must be fully visible.
    const chipBoxes = await page.locator('.origin-starter-chip').evaluateAll((elements) =>
      elements.map((element) => {
        const box = element.getBoundingClientRect();
        return { left: box.left, right: box.right, top: box.top, bottom: box.bottom, height: box.height };
      }));
    expect(chipBoxes).toHaveLength(4);
    for (const box of chipBoxes) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(320);
      expect(box.top).toBeGreaterThanOrEqual(0);
      expect(box.bottom).toBeLessThanOrEqual(568);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const noticeBox = await page.getByTestId('origin-home-notice').boundingBox();
    expect(noticeBox).not.toBeNull();
    expect(Math.max(...chipBoxes.map((box) => box.bottom))).toBeLessThanOrEqual(noticeBox!.y);
    expect(noticeBox!.y + noticeBox!.height).toBeLessThanOrEqual(composerBox!.y);
    await expect(page.getByTestId('origin-home-notice')).toContainText('新しいお知らせはありません');
  });
});

  test('keeps the home group tight at the top and pins the composer to the bottom at 390px', async ({ page }) => {
    const viewport = { width: 390, height: 844 };
    await page.setViewportSize(viewport);
    await page.goto('/');
    const safeAreaBottom = await bottomSafeAreaInset(page);
    const scrollBottom = await scrollViewportBottom(page);
    const bottomOffset = Math.max(COMPOSER_BOTTOM_FLOOR_PX, safeAreaBottom) + await scrollViewportBottomPadding(page);

    const presence = page.getByTestId('origin-orin-presence');
    const heading = page.locator('.origin-app main h1').first();
    const description = page.locator('.origin-app main h1 + p').first();
    const chips = page.getByTestId('origin-starter-chips');
    const composer = page.locator('.origin-composer');

    await expect(page.getByTestId('origin-core-logo')).toHaveCount(0);
    await expect(heading).toBeVisible();
    await expect(description).toBeVisible();
    await expect(composer).toBeVisible();

    const presenceBox = await presence.boundingBox();
    const headingBox = await heading.boundingBox();
    const descriptionBox = await description.boundingBox();
    const chipsBox = await chips.boundingBox();
    const composerBox = await composer.boundingBox();

    expect(presenceBox).not.toBeNull();
    expect(headingBox).not.toBeNull();
    expect(descriptionBox).not.toBeNull();
    expect(chipsBox).not.toBeNull();
    expect(composerBox).not.toBeNull();

    expect(headingBox!.y).toBeGreaterThan(80);
    expect(headingBox!.y).toBeLessThan(viewport.height * 0.55);
    // Home group contract (external evaluation fix, 2026-11-25):
    // the Orin presence, the heading and the description form ONE
    // group with fixed internal spacing (24px / 16px design values,
    // asserted with slack for font rendering). This supersedes the
    // 2026-11-14 calibration, which centred the intro and capped
    // the description-to-composer distance at 30% of the viewport:
    // the group's gaps are the contract, and the flexible void
    // collects above the bottom-pinned composer instead of inside
    // the group (measured before the fix: presence-to-heading
    // 151px, heading-to-description 64px).
    // Preview residual (2026-12-16): on tall phones the void above
    // the composer still read as ~1/3 of the screen, so the intro
    // shares it above the heading (margin 10dvh, cap 96px); the
    // presence-to-heading gap contract is <=140px (measured 134px at 390x844) (raised 2026-12-17
    // with the 13dvh intro cap, external re-inspection 7.4/10) and the heading
    // stays in the upper band (<55% asserted above).
    expect(headingBox!.y - (presenceBox!.y + presenceBox!.height)).toBeLessThanOrEqual(140);
    expect(descriptionBox!.y - (headingBox!.y + headingBox!.height)).toBeLessThanOrEqual(24);
    // Chip placement (adopted 2026-12-17, Claude external 7.8/10):
    // below 640px the chips wrap into two centred rows directly
    // under the description (measured gap 32px at 390x844), all
    // four fully visible with no horizontal scroll and no chevron;
    // the remaining void collects below the chips, above the
    // bottom-pinned composer. This supersedes the 2026-11-29
    // single-line row attached to the composer.
    expect(descriptionBox!.y + descriptionBox!.height).toBeLessThan(chipsBox!.y);
    expect(chipsBox!.y - (descriptionBox!.y + descriptionBox!.height)).toBeLessThanOrEqual(40);
    expect(chipsBox!.height).toBeLessThanOrEqual(100);
    await expect(page.getByTestId('origin-starter-chips-more')).toHaveCount(0);
    expect(descriptionBox!.y + descriptionBox!.height).toBeLessThan(composerBox!.y);
    // Claude re-inspection 8.4/10 (2026-12-17): the former 172px
    // void below the chips is now the notice card. It sits between
    // the chips and the composer with only designed margins left
    // (<=20px each side), so no blank band remains.
    const noticeBox = await page.getByTestId('origin-home-notice').boundingBox();
    expect(noticeBox).not.toBeNull();
    expect(noticeBox!.y - (chipsBox!.y + chipsBox!.height)).toBeLessThanOrEqual(20);
    expect(composerBox!.y - (noticeBox!.y + noticeBox!.height)).toBeLessThanOrEqual(20);
    expect(noticeBox!.height).toBeGreaterThanOrEqual(100);
    await expect(page.getByTestId('origin-home-notice')).toContainText('新しいお知らせはありません');
    expect(composerBox!.y + composerBox!.height).toBeGreaterThanOrEqual(scrollBottom - bottomOffset - 1);
    expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(scrollBottom - bottomOffset + 1);
  });

for (const viewport of [{ width: 320, height: 568 }, { width: 390, height: 844 }, { width: 390, height: 560 }]) {
  test(`keeps the add menu above long input at ${viewport.width}x${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const input = page.getByTestId('origin-home-request');
    await input.fill('長文でも入力と操作を確認します。\n'.repeat(20));
    await page.getByTestId('origin-add-menu-toggle').click();
    const menu = page.getByRole('menu', { name: '追加機能' });
    await expect(menu).toBeVisible();
    const menuBox = await menu.boundingBox();
    const composerBox = await page.locator('.origin-composer').boundingBox();
    expect(menuBox).not.toBeNull();
    expect(composerBox).not.toBeNull();
    expect(menuBox!.x).toBeGreaterThanOrEqual(0);
    expect(menuBox!.x + menuBox!.width).toBeLessThanOrEqual(viewport.width);
    expect(menuBox!.y).toBeGreaterThanOrEqual(0);
    expect(menuBox!.y + menuBox!.height).toBeLessThanOrEqual(composerBox!.y - 4);
    expect(composerBox!.y + composerBox!.height).toBeLessThanOrEqual(viewport.height);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(menu).not.toBeVisible();
  });
}
