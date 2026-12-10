import { test, expect, selectors } from './fixtures';

async function waitForFilterToSettle(page: import('@playwright/test').Page) {
  await expect(page.locator('.pagefind-ui__button')).toHaveCount(0, { timeout: 15_000 });
}

/**
 * Collect hrefs from results not hidden by the product filter (display: none).
 * Playwright's :visible pseudo-selector doesn't reliably catch inline style hiding,
 * so we use page.evaluate to check computed display.
 */
async function getVisibleResultHrefs(page: import('@playwright/test').Page): Promise<string[]> {
  return page.evaluate(() => {
    const results = document.querySelectorAll('.pagefind-ui__result');
    const hrefs: string[] = [];
    results.forEach(result => {
      const el = result as HTMLElement;
      if (getComputedStyle(el).display === 'none') return;
      const link = el.querySelector('a.pagefind-ui__result-link');
      if (link) hrefs.push(link.getAttribute('href') || '');
    });
    return hrefs;
  });
}

test.describe('Search', () => {
  test('searching from non-product pages includes product documentation', async ({ page }) => {
    await page.goto('/core/');
    const latestOption = page.locator(`${selectors.versionSelect} option[value="latest"]`);
    await expect(latestOption).toHaveText(/^Latest \(\d+\.\d+\)$/);
    const latestDisplay = await latestOption.textContent();
    const latestMinor = latestDisplay?.match(/\((\d+\.\d+)\)/)?.[1];
    expect(latestMinor).toBeTruthy();
    const latestSlug = `v${latestMinor?.replace('.', '-')}`;

    for (const path of ['/', '/not-a-real-page']) {
      await page.goto(path);
      await page.locator(selectors.searchButton).click();
      await page.locator(selectors.searchInput).fill('local demo');
      const firstResult = page.locator(`${selectors.searchResult}:visible`).first();
      await expect(firstResult).toBeVisible({ timeout: 10_000 });
      await expect(firstResult.locator('a').first()).toHaveAttribute(
        'href',
        new RegExp(`^/core/${latestSlug}/`),
      );
    }
  });

  test('search can be reopened after navigating to a result', async ({ page }) => {
    await page.goto('/core/');

    await page.locator(selectors.searchButton).click();
    await page.locator(selectors.searchInput).fill('local demo');

    const firstResult = page.locator(`${selectors.searchResult}:visible`).first();
    await expect(firstResult).toBeVisible({ timeout: 10_000 });
    await waitForFilterToSettle(page);
    const documentStart = await page.evaluate(() => performance.timeOrigin);

    const href = await firstResult.locator('a').first().getAttribute('href');
    expect(href).toBeTruthy();
    // Pin the click to the URL we inspected. The first visible result is a live
    // locator and can resolve to a different result if filtering changes it.
    await page.locator(`${selectors.searchResult} a[href="${href}"]`).first().click();

    await expect(page).toHaveURL(href as string);
    await expect(page.locator(selectors.searchDialog)).not.toBeVisible();
    await expect(page.locator(selectors.searchInput)).toHaveValue('');
    expect(await page.evaluate(() => performance.timeOrigin)).toBe(documentStart);

    await page.locator(selectors.searchButton).click();
    await expect(page.locator(selectors.filterContainer)).toBeVisible();
    await page.locator(selectors.searchInput).fill('local demo');
    await expect(firstResult).toBeVisible({ timeout: 10_000 });
    await expect(page.locator(selectors.searchInput)).toHaveCount(1);
  });

  test('bundle search keeps pending results out of the scroll area', async ({ page }) => {
    let releaseFragments!: () => void;
    const pendingFragments = new Promise<void>(resolve => { releaseFragments = resolve; });
    await page.route('**/*.pf_fragment', async route => {
      await pendingFragments;
      await route.continue();
    });

    await page.goto('/core/');
    await page.locator(selectors.searchButton).click();
    const visibleResults = page.locator(`${selectors.searchResult}:visible`);
    try {
      await page.locator(selectors.searchInput).fill('bundle');
      await expect(page.locator('.pagefind-ui__loading').first()).toBeAttached();
      await expect(visibleResults).toHaveCount(0);
      await expect(page.locator('.pagefind-ui__button')).not.toBeVisible();
    } finally {
      releaseFragments();
    }

    await expect(visibleResults.first()).toBeVisible({ timeout: 15_000 });
    const scrollArea = page.locator('dialog .dialog-frame');
    await expect.poll(() => scrollArea.evaluate(element => element.scrollHeight - element.clientHeight)).toBeGreaterThan(600);
    await scrollArea.hover();
    await page.mouse.wheel(0, 600);
    await expect.poll(() => scrollArea.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
    await waitForFilterToSettle(page);
    expect(await scrollArea.evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  });

  test('filtering to CLI only shows results linking to /cli/ pages', async ({ page }) => {
    await page.goto('/core/');

    await page.locator(selectors.searchButton).click();
    await page.locator(selectors.searchInput).fill('UDS CLI');
    await expect(page.locator(`${selectors.searchResult}:visible`).first()).toBeVisible({ timeout: 10_000 });

    await page.locator(selectors.filterButton).filter({ hasText: 'CLI' }).click();
    await waitForFilterToSettle(page);

    await expect.poll(async () => {
      const hrefs = await getVisibleResultHrefs(page);
      return hrefs.length > 0 && hrefs.every(href => href.startsWith('/cli/'));
    }, { message: 'Expected at least one visible result and only CLI pages', timeout: 15_000 }).toBe(true);
  });

  test('filtering to Core only shows results linking to /core/ pages', async ({ page }) => {
    await page.goto('/core/');

    await page.locator(selectors.searchButton).click();
    await page.locator(selectors.searchInput).fill('overview');
    await expect(page.locator(`${selectors.searchResult}:visible`).first()).toBeVisible({ timeout: 10_000 });

    await page.locator(selectors.filterButton).filter({ hasText: 'Core' }).click();
    await waitForFilterToSettle(page);

    const hrefs = await getVisibleResultHrefs(page);
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      expect(href, `Expected Core page but got ${href}`).toMatch(/^\/core\//);
    }
  });

  test('Escape dismisses search and returns user to the page they were on', async ({ page }) => {
    await page.goto('/core/');

    await page.locator(selectors.searchButton).click();
    await page.locator(selectors.searchInput).fill('deploy');
    await expect(page.locator(`${selectors.searchResult}:visible`).first()).toBeVisible({ timeout: 10_000 });

    await page.keyboard.press('Escape');
    await expect(page.locator(selectors.searchDialog)).not.toBeVisible();
    await expect(page).toHaveURL(/\/core\/v\d+-\d+\//);
  });
});
