import { test, expect, type Page } from '@playwright/test';

const browserErrors = new Map<Page, string[]>();
test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  browserErrors.set(page, errors);
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  await page.goto('/');
  await expect(page.getByText('浏览器演示', { exact: true })).toBeVisible();
});
test.afterEach(async ({ page }) => { expect(browserErrors.get(page) ?? [], 'No browser console errors or uncaught exceptions').toEqual([]); });

async function setup(page: Page) {
  await page.getByRole('button', { name: '选择原片目录', exact: true }).click();
  await page.getByRole('button', { name: '选择片段输出目录', exact: true }).click();
  await page.getByRole('button', { name: '保存目录配置' }).click();
  await expect(page.getByText('配置已保存 · 原片与输出分开存放')).toBeVisible();
  await page.getByRole('button', { name: '扫描目录', exact: true }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(50);
}

async function screenshot(page: Page, name: string) {
  await page.evaluate(() => { (document.activeElement as HTMLElement | null)?.blur(); window.scrollTo(0, 0); });
  await page.screenshot({ path: `artifacts/ui/${name}.png`, fullPage: true });
}

test('first-run folder draft survives idle polls and saves only with two directories', async ({ page }) => {
  await expect(page.getByText('把录像目录加入工作空间')).toBeVisible();
  await screenshot(page, 'first-run');
  await page.getByRole('button', { name: '选择原片目录', exact: true }).click();
  await expect(page.getByRole('textbox', { name: '原片目录路径' })).toHaveValue('/Volumes/fnOS/小米录像');
  await expect(page.getByRole('button', { name: '保存目录配置' })).toBeDisabled();
  await page.waitForTimeout(3300);
  await expect(page.getByRole('textbox', { name: '原片目录路径' })).toHaveValue('/Volumes/fnOS/小米录像');
  await expect(page.getByText('把录像目录加入工作空间')).toBeVisible();
  await page.getByRole('button', { name: '选择片段输出目录', exact: true }).click();
  await page.getByRole('button', { name: '保存目录配置' }).click();
  await expect(page.getByRole('button', { name: '扫描目录', exact: true })).toBeEnabled();
  await expect(page.getByText('目录已就绪，开始扫描录像')).toBeVisible();
});

test('bounded library pagination, visible-page selection, filtering and review seeking', async ({ page }) => {
  await setup(page);
  await page.getByRole('checkbox', { name: '选择本页录像' }).check();
  await expect(page.getByText('已选', { exact: false }).filter({ hasText: '50' }).first()).toBeVisible();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(17);
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  await page.waitForTimeout(3300);
  await expect(page.getByText('筛选结果 67 个 · 已选 51 个')).toBeVisible();
  await page.getByRole('textbox', { name: '搜索录像' }).fill('小米摄像机/客厅');
  await expect(page.getByTestId('file-row')).toHaveCount(22);
  await page.getByRole('textbox', { name: '搜索录像' }).fill('does-not-exist');
  await expect(page.getByText('没有匹配的录像')).toBeVisible();
  await page.getByRole('button', { name: '重置筛选' }).click();
  await page.getByRole('button', { name: '清空', exact: true }).click();
  await page.getByTestId('file-row').first().getByRole('button').click();
  await page.getByRole('button', { name: '播放保留区间 2' }).click();
  await expect(page.getByTestId('demo-preview')).toContainText('02:08 / 05:00');
  await page.getByRole('slider', { name: '原片时间轴' }).focus();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('slider', { name: '原片时间轴' })).toHaveValue('128.1');
  await screenshot(page, 'library-review');
  await page.getByRole('combobox', { name: '筛选状态' }).click();
  await page.getByRole('option', { name: /未检出人/ }).click();
  await expect(page.getByTestId('file-row')).toHaveCount(1);
  await page.getByRole('combobox', { name: '筛选状态' }).click();
  await page.getByRole('option', { name: '全部状态', exact: true }).click();
  await page.getByTestId('file-row').nth(1).getByRole('button').click();
  await page.getByRole('button', { name: '预览导出片段 2' }).click();
  await expect(page.getByText('正在预览片段 · 原片 02:08–02:34')).toBeVisible();
  await page.getByRole('button', { name: '在 Finder 中显示片段 2' }).click();
  await expect(page.getByText('模拟模式无法打开 Finder。桌面应用会定位真实的本地或 NAS 文件。')).toBeVisible();
});

test('active poll progress and pause preserve selected file', async ({ page }) => {
  await setup(page);
  await page.getByTestId('file-row').nth(4).getByRole('checkbox').check();
  await page.getByRole('button', { name: '分析已选 1 个' }).click();
  await expect(page.getByRole('button', { name: '暂停处理' })).toBeVisible();
  await expect(page.getByTestId('file-row').nth(4)).toContainText('分析中');
  await expect(page.getByTestId('file-row').nth(4).getByLabel(/分析进度/)).toHaveAttribute('aria-label', /分析进度 (25|50|75)%/);
  await page.getByRole('button', { name: '暂停处理' }).click();
  await expect(page.getByRole('button', { name: '分析已选 1 个' })).toBeVisible();
  await expect(page.getByTestId('file-row').nth(4).getByRole('checkbox')).toBeChecked();
  await expect(page.getByTestId('file-row').nth(4)).toContainText('待分析');
});

test('processing speed setting preserves analysis and starts two selected files', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  const speed = page.getByRole('combobox', { name: '同时分析', exact: true });
  await expect(speed).toContainText('2 段录像');
  await speed.click();
  await page.getByRole('option', { name: '1 段录像（省资源）', exact: true }).click();
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.getByRole('button', { name: '录像库', exact: true }).click();
  await expect(page.getByTestId('file-row').first()).toContainText('待导出');
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await speed.click();
  await page.getByRole('option', { name: '2 段录像（推荐）', exact: true }).click();
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await page.getByRole('button', { name: '录像库', exact: true }).click();
  for (const row of [3, 4]) await page.getByTestId('file-row').nth(row).getByRole('checkbox').check();
  await page.getByRole('button', { name: '分析已选 2 个' }).click();
  for (const row of [3, 4]) await expect(page.getByTestId('file-row').nth(row)).toContainText('分析中');
  await page.getByRole('button', { name: '暂停处理' }).click();
  for (const row of [3, 4]) await expect(page.getByTestId('file-row').nth(row)).toContainText('待分析');
});

test('settings drafts survive polls and navigation, validate, save, and invalidate detection results', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await page.getByRole('spinbutton', { name: '采样帧率', exact: true }).fill('3');
  await page.waitForTimeout(3300);
  await expect(page.getByRole('spinbutton', { name: '采样帧率', exact: true })).toHaveValue('3');
  await page.getByRole('button', { name: '录像库', exact: true }).click();
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await expect(page.getByRole('spinbutton', { name: '采样帧率', exact: true })).toHaveValue('3');
  await page.getByRole('spinbutton', { name: '自动扫描间隔', exact: true }).fill('4');
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('5–3600');
  await page.getByRole('spinbutton', { name: '自动扫描间隔', exact: true }).fill('30');
  await page.getByRole('switch', { name: '自动扫描与分析' }).check();
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存配置', exact: true })).toBeDisabled();
  await expect(page.getByText('自动扫描已开启')).toBeVisible();
  await screenshot(page, 'settings');
  await page.getByRole('button', { name: '录像库', exact: true }).click();
  await expect(page.getByTestId('file-row').first()).toContainText('待分析');
  await page.getByRole('button', { name: '活动记录', exact: true }).click();
  await expect(page.getByText('【模拟】检测参数已更改，现有非隔离文件需重新分析')).toBeVisible();
  await page.getByRole('combobox', { name: '筛选活动级别' }).click();
  await page.getByRole('option', { name: '提醒', exact: true }).click();
  await expect(page.getByText('【模拟】检测参数已更改，现有非隔离文件需重新分析')).toBeVisible();
  await screenshot(page, 'activity');
});

test('empty-result quarantine requires exact phrase, keyboard cancel and confirmed restore', async ({ page }) => {
  await setup(page);
  await page.getByTestId('file-row').nth(2).getByRole('button').click();
  await expect(page.getByText('未检出人，仍需人工查看原片。')).toBeVisible();
  await page.getByRole('button', { name: '移入隔离区', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('隔离仍占用存储空间，不会释放磁盘空间。');
  await expect(dialog.getByRole('button', { name: '确认移入隔离区' })).toBeDisabled();
  await dialog.getByRole('textbox').fill('移入隔离区 ');
  await expect(dialog.getByRole('button', { name: '确认移入隔离区' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  await expect(page.getByRole('button', { name: '移入隔离区', exact: true })).toBeFocused();
  await page.getByRole('button', { name: '移入隔离区', exact: true }).click();
  await dialog.getByRole('textbox').fill('移入隔离区');
  await expect(dialog.getByRole('button', { name: '确认移入隔离区' })).toBeEnabled();
  await screenshot(page, 'quarantine-confirm');
  await dialog.getByRole('button', { name: '确认移入隔离区' }).focus();
  await page.keyboard.press('Enter');
  await expect(dialog).not.toBeVisible();
  await expect(page.getByTestId('file-row').nth(2)).toContainText('已隔离');
  await page.getByRole('button', { name: '恢复原片', exact: true }).click();
  await expect(dialog).toContainText('不会覆盖');
  await dialog.getByRole('button', { name: '确认恢复原片' }).click();
  await expect(page.getByTestId('file-row').nth(2)).toContainText('未检出人');
});

test('export mode persists and keeps analyzed intervals when changed', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  const mode = page.getByRole('combobox', { name: '导出模式', exact: true });
  await expect(mode).toContainText('快速复制');
  await mode.click();
  await page.getByRole('option', { name: '精确／兼容转码（H.264）', exact: true }).click();
  await page.getByRole('button', { name: '保存配置', exact: true }).click();
  await expect(page.getByRole('button', { name: '保存配置', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '录像库', exact: true }).click();
  await expect(page.getByTestId('file-row').first()).toContainText('待导出');
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await expect(mode).toContainText('精确／兼容转码');
});

test('verified export and quarantined clips remain reviewable at minimum desktop size', async ({ page }) => {
  await setup(page);
  await page.getByRole('button', { name: '导出当前录像' }).click();
  await expect(page.getByRole('button', { name: '预览导出片段 1' })).toBeVisible({ timeout: 10000 });
  await expect(page.getByTestId('file-row').first()).toContainText('已导出');
  await page.getByRole('button', { name: '移入隔离区', exact: true }).click();
  await expect(page.getByRole('dialog').getByRole('textbox')).toHaveCount(0);
  await page.getByRole('button', { name: '确认移入隔离区' }).click();
  await page.getByRole('button', { name: '预览导出片段 1' }).click();
  await expect(page.getByText('正在预览片段 · 原片 00:24–01:01')).toBeVisible();
  await page.setViewportSize({ width: 1060, height: 720 });
  await screenshot(page, 'compact-desktop');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole('button', { name: '恢复原片', exact: true }).click();
  await page.getByRole('button', { name: '确认恢复原片' }).click();
  await expect(page.getByTestId('file-row').first()).toContainText('已导出');
});
