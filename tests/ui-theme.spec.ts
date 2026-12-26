import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

async function chooseTheme(page: Page, name: string) {
  const theme = name === '深色' ? 'dark' : name === '浅色' ? 'light' : 'system';
  const label = theme === 'dark' ? '暗黑模式' : theme === 'light' ? '明亮模式' : '跟随系统';
  await page.getByRole('button', { name: /^外观：/ }).click();
  await page.getByRole('menuitemradio', { name: label, exact: true }).click();
  await expect(page.getByRole('menu', { name: /^外观：/ })).toHaveCount(0);
  if (theme !== 'system') await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
}

async function scanDemo(page: Page) {
  await page.getByRole('button', { name: '选择原片目录', exact: true }).click();
  await page.getByRole('button', { name: '选择片段输出目录', exact: true }).click();
  await page.getByRole('button', { name: '保存目录配置' }).click();
  await page.getByRole('button', { name: '扫描目录', exact: true }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(50);
}

test('appearance menu persists explicit choices and returns to following the system', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  expect(await page.locator('html').getAttribute('data-theme')).toBe('light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await chooseTheme(page, '浅色');
  expect(await page.evaluate(() => localStorage.getItem('personcut-theme'))).toBe('light');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await chooseTheme(page, '深色');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await chooseTheme(page, '跟随系统');
  expect(await page.evaluate(() => localStorage.getItem('personcut-theme'))).toBe('system');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await page.reload();
  await expect(page.getByRole('button', { name: '外观：跟随系统（当前明亮）', exact: true })).toBeVisible();
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.getByRole('button', { name: '外观：跟随系统（当前暗黑）', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^外观：/ }).click();
  await expect(page.getByRole('menuitemradio', { name: '跟随系统', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Escape');
});

test('the appearance menu supports keyboard choices, checked states and dismissal', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await page.goto('/');
  const toggle = page.getByRole('button', { name: /^外观：/ });
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio', { name: '跟随系统', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('Home');
  await expect(page.getByRole('menuitemradio', { name: '明亮模式', exact: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('menuitemradio', { name: '暗黑模式', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(toggle).toBeFocused();
  await page.keyboard.press('Space');
  await expect(page.getByRole('menuitemradio', { name: '暗黑模式', exact: true })).toHaveAttribute('aria-checked', 'true');
  await page.keyboard.press('End');
  await expect(page.getByRole('menuitemradio', { name: '跟随系统', exact: true })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(toggle).toBeFocused();
  await toggle.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(toggle).toBeFocused();
  await expect(toggle).toHaveAttribute('title', '外观：跟随系统（当前明亮）');
  expect(await toggle.boundingBox()).toMatchObject({ width: 32, height: 32 });
  await expect(page.getByRole('combobox', { name: '外观模式' })).toHaveCount(0);
});

test('all pages keep the appearance menu at the header right edge without overflow', async ({ page }) => {
  await page.goto('/');
  for (const width of [1320, 1060]) {
    await page.setViewportSize({ width, height: 720 });
    let initial: { x: number; y: number; width: number; height: number } | null = null;
    for (const navigation of ['录像库', '处理设置', '活动记录']) {
      await page.getByRole('button', { name: navigation, exact: true }).click();
      const trigger = page.locator('.page-header').getByRole('button', { name: /^外观：/ });
      const box = (await trigger.boundingBox())!;
      const header = (await page.locator('.page-header').boundingBox())!;
      const checks = (await page.locator('.system-checks').boundingBox())!;
      expect(Math.abs(box.x + box.width - header.x - header.width)).toBeLessThanOrEqual(1);
      expect(box.x - checks.x - checks.width).toBeGreaterThanOrEqual(12);
      if (initial) expect(box).toEqual(initial);
      initial = box;
      await expect(page.locator('.sidebar').getByRole('button', { name: /^外观：/ })).toHaveCount(0);
      await trigger.click();
      await expect(page.getByRole('menuitemradio')).toHaveCount(3);
      const menu = (await page.getByRole('menu').boundingBox())!;
      expect(menu.x).toBeGreaterThanOrEqual(0);
      expect(menu.x + menu.width).toBeLessThanOrEqual(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.locator('h1').click();
      await expect(page.getByRole('menu')).toHaveCount(0);
    }
  }
});

test('viewport boundaries suppress rubber banding while the document remains scrollable', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 });
  await page.addInitScript(() => localStorage.setItem('personcut-theme', 'dark'));
  await page.goto('/');
  await expect(page.locator('html')).toHaveCSS('overscroll-behavior-y', 'none');
  const sidebar = await page.locator('.sidebar').boundingBox();
  await page.mouse.move(700, 200);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(0);
  await page.mouse.wheel(0, -2000);
  await expect.poll(() => page.evaluate(() => scrollY)).toBe(0);
  expect(await page.locator('.sidebar').boundingBox()).toEqual(sidebar);
});

test('appearance still works when local storage is unavailable', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => {
    Storage.prototype.getItem = () => { throw new DOMException('Unavailable', 'SecurityError'); };
    Storage.prototype.setItem = () => { throw new DOMException('Unavailable', 'SecurityError'); };
  });
  await page.goto('/');
  await chooseTheme(page, '深色');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  expect(errors).toEqual([]);
});

for (const [mode, background] of [['light', 'rgb(246, 246, 247)'], ['dark', 'rgb(28, 28, 30)']] as const) {
  test(`${mode} restores the saved palette and matching browser chrome`, async ({ page }) => {
    await page.addInitScript(mode => localStorage.setItem('personcut-theme', mode), mode);
    await page.emulateMedia({ colorScheme: mode === 'dark' ? 'light' : 'dark' });
    await page.goto('/');
    await expect(page.locator('html')).toHaveAttribute('data-theme', mode);
    await expect(page.locator('body')).toHaveCSS('background-color', background);
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', mode === 'dark' ? '#1c1c1e' : '#f6f6f7');
    await page.reload();
    await expect(page.locator('body')).toHaveCSS('background-color', background);
  });
}

test('theme changes preserve the workspace, selection and settings draft', async ({ page }) => {
  await page.goto('/');
  await scanDemo(page);
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await page.getByRole('spinbutton', { name: '前置保留', exact: true }).fill('8');
  await page.getByRole('button', { name: '录像库', exact: true }).click();
  const frame = () => page.locator('.sidebar, .page-header, .directory-section, .overview, .library, .review').evaluateAll(elements => elements.map(el => {
    const { x, y, width, height } = el.getBoundingClientRect();
    return { x, y, width, height, scroll: scrollY };
  }));
  const initial = await frame();
  for (const name of ['深色', '浅色', '深色', '跟随系统']) {
    await chooseTheme(page, name);
    const current = await frame();
    for (let i = 0; i < initial.length; i++) {
      for (const key of ['x', 'y', 'width', 'height', 'scroll'] as const) {
        expect(Math.abs(current[i][key] - initial[i][key]), `${name}: ${i} ${key}`).toBeLessThanOrEqual(1);
      }
    }
    await expect(page.getByTestId('file-row').first().getByRole('checkbox')).toBeChecked();
  }
  await expect(page.locator('html')).not.toHaveClass(/theme-changing/);
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: '前置保留', exact: true })).toHaveValue('8');
  await expect(page.getByRole('button', { name: '保存配置', exact: true })).toBeEnabled();
});

test('reduced motion applies to the new controls and theme changes', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await chooseTheme(page, '深色');
  const durations = await page.getByRole('button', { name: /^外观：/ }).evaluate(el => getComputedStyle(el).transitionDuration.split(',').map(Number.parseFloat));
  expect(durations.every(duration => duration <= .001)).toBe(true);
  await expect(page.locator('html')).not.toHaveClass(/theme-changing/);
});

test('status filter supports keyboard selection without changing the current selection', async ({ page }) => {
  await page.goto('/');
  await scanDemo(page);
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  const filter = page.getByRole('combobox', { name: '筛选状态', exact: true });
  await filter.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('option', { name: /未检出人/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('file-row')).toHaveCount(1);
  await expect(filter).toBeFocused();
  await expect(page.getByText('筛选结果 1 个 · 已选 1 个')).toBeVisible();
  await filter.click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).not.toBeVisible();
  await expect(filter).toBeFocused();
});

for (const theme of ['浅色', '深色']) {
  test(`${theme} keeps secondary text readable and fits the minimum desktop size`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    if (theme === '深色') await chooseTheme(page, theme);
    await scanDemo(page);
    const measurements = await page.locator('.panel-heading p, .file-text small, .stat small, .status-pill, th, .workspace-toolbar small').evaluateAll(elements => {
      const rgb = (value: string) => value.match(/[\d.]+/g)!.slice(0, 3).map(Number);
      const luminance = (color: number[]) => color.map(value => {
        const v = value / 255;
        return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
      }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
      return elements.filter(el => (el as HTMLElement).offsetHeight > 0).map(el => {
        const style = getComputedStyle(el);
        let node: Element | null = el;
        let background = 'rgb(255, 255, 255)';
        while (node) {
          const candidate = getComputedStyle(node).backgroundColor;
          if (candidate !== 'rgba(0, 0, 0, 0)' && candidate !== 'transparent') { background = candidate; break; }
          node = node.parentElement;
        }
        const a = luminance(rgb(style.color)), b = luminance(rgb(background));
        return { text: el.textContent?.slice(0, 70), size: parseFloat(style.fontSize), contrast: (Math.max(a, b) + .05) / (Math.min(a, b) + .05) };
      });
    });
    expect(measurements.length).toBeGreaterThan(20);
    for (const measurement of measurements) {
      expect(measurement.size, JSON.stringify(measurement)).toBeGreaterThanOrEqual(12);
      expect(measurement.contrast, JSON.stringify(measurement)).toBeGreaterThanOrEqual(4.5);
    }
    await page.setViewportSize({ width: 1060, height: 720 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const search = await page.getByRole('textbox', { name: '搜索录像' }).boundingBox();
    const filter = await page.getByRole('combobox', { name: '筛选状态' }).boundingBox();
    expect(Math.abs(search!.height - filter!.height)).toBeLessThanOrEqual(2);
    expect(search!.width).toBeGreaterThanOrEqual(180);
    const successColor = await page.locator('.status-exported').first().evaluate(el => getComputedStyle(el).backgroundColor);
    const warningColor = await page.locator('.status-empty').first().evaluate(el => getComputedStyle(el).backgroundColor);
    expect(successColor).not.toBe('rgba(0, 0, 0, 0)');
    expect(warningColor).not.toBe(successColor);
    await page.screenshot({ path: `artifacts/ui-theme/${theme}-compact.png`, fullPage: true });
  });

  test(`${theme} passes accessibility checks across the library, settings and activity`, async ({ page }) => {
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    await chooseTheme(page, theme);
    await scanDemo(page);
    for (const name of ['录像库', '处理设置', '活动记录']) {
      await page.getByRole('button', { name, exact: true }).click();
      if (name === '处理设置') {
        const cards = await page.locator('.settings-page > .directory-section, .settings-page > .settings-summary-grid, .settings-page > .settings-output-note, .settings-page > .settings-grid, .settings-page > .advanced-settings').evaluateAll(elements => elements.map(el => {
          const { top, bottom } = el.getBoundingClientRect();
          return { top, bottom };
        }));
        expect(cards).toHaveLength(5);
        for (let i = 1; i < cards.length; i++) {
          expect(cards[i].top - cards[i - 1].bottom, `settings section ${i} spacing`).toBeGreaterThanOrEqual(16);
          expect(cards[i].top - cards[i - 1].bottom, `settings section ${i} spacing`).toBeLessThanOrEqual(24);
        }
      }
      const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
      await page.getByRole('button', { name: /^外观：/ }).click();
      const menuResults = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
      expect(menuResults.violations, JSON.stringify(menuResults.violations, null, 2)).toEqual([]);
      await page.keyboard.press('Escape');
      await page.screenshot({ path: `artifacts/ui-theme/${theme}-${name}.png`, fullPage: true });
    }
  });

  test(`${theme} confirmation remains readable and restores keyboard focus`, async ({ page }) => {
    await page.goto('/');
    await chooseTheme(page, theme);
    await scanDemo(page);
    await page.getByTestId('file-row').nth(2).getByRole('button').click();
    const trigger = page.getByRole('button', { name: '移入隔离区', exact: true });
    await trigger.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21aa']).analyze();
    expect(results.violations, JSON.stringify(results.violations, null, 2)).toEqual([]);
    await page.screenshot({ path: `artifacts/ui-theme/${theme}-confirmation.png`, fullPage: true });
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(trigger).toBeFocused();
  });
}
