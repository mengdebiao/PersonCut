import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { createDemoBridge, defaultSettings, demoFiles, emptyDemoSnapshot } from '../src/demo';
import type { Bridge } from '../src/bridge';
import type { Activity, FileJob, Settings } from '../src/types';

type NativeHost = { reset: (configured: boolean, activityCount?: number, files?: FileJob[]) => void; activity: Activity[]; exports: string[][]; removals: Record<string, any>[]; removalFailures: Map<string, string>; errors: Map<string, string>; cancelDirectory: boolean; offline: boolean; windowBackgrounds: string[]; windowThemes: (string | null)[] };
const test = base.extend<{ host: NativeHost }>({
  host: async ({ page }, use) => {
    let api: Bridge;
    const host: NativeHost = {
      activity: [], exports: [], removals: [], removalFailures: new Map(), errors: new Map(), cancelDirectory: false, offline: false, windowBackgrounds: [], windowThemes: [],
      reset(configured, activityCount = 0, files) {
        host.activity = [];
        host.exports = [];
        const snapshot = emptyDemoSnapshot();
        if (configured) {
          snapshot.settings = { ...defaultSettings, sourceDir: '/录像', outputDir: '/片段' };
          snapshot.files = files ?? demoFiles('/录像', '/片段', '2026-12-24T10:00:00Z');
        }
        snapshot.activity = Array.from({ length: activityCount }, (_, i) => ({
          id: `record-${i}`, at: new Date(Date.UTC(2026, 11, 24, 10, 0, i)).toISOString(), level: i % 2 ? 'success' : 'info',
          message: `测试操作记录 ${i + 1}`, fileId: 'demo-0',
        }));
        api = createDemoBridge(snapshot);
      },
    };
    host.reset(true);
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.exposeFunction('layoutTestInvoke', async (command: string, args: Record<string, any>) => {
      if (command === 'get_snapshot' && host.offline) throw new Error('测试服务已断开');
      const problem = host.errors.get(command);
      if (problem) throw new Error(problem);
      // Keep a real pending interval: native work does not complete in the click's React batch.
      if (command !== 'get_snapshot' && !command.startsWith('plugin:')) await new Promise(resolve => setTimeout(resolve, 160));
      switch (command) {
        case 'plugin:window|set_theme': host.windowThemes.push(args.value); return null;
        case 'plugin:window|set_background_color': host.windowBackgrounds.push(args.value); return null;
        case 'get_desktop_event': return { sequence: 0, page: null, notice: null, error: null };
        case 'plugin:event|listen': return 1;
        case 'plugin:event|unlisten': return null;
        case 'get_snapshot': {
          const snapshot = await api.getSnapshot();
          return { ...snapshot, activity: [...snapshot.activity, ...host.activity] };
        }
        case 'update_settings': return api.updateSettings(args.settings as Settings);
        case 'scan_source': return api.scan();
        case 'start_analysis': return api.start(args.fileIds ?? undefined);
        case 'pause_analysis': return api.pause();
        case 'retry_file': return api.retry(args.fileId);
        case 'export_files': host.exports.push(args.fileIds); return api.exportFiles(args.fileIds);
        case 'quarantine_files': return api.quarantine(args.fileIds, args.confirmation);
        case 'restore_files': return api.restore(args.fileIds);
        case 'remove_files': {
          host.removals.push(args);
          const result = await api.removeFiles(args.targets.filter((t: { fileId: string }) => !host.removalFailures.has(t.fileId)), args.mode, args.confirmation, args.reviewedEmpty);
          result.failures.push(...args.targets.filter((t: { fileId: string }) => host.removalFailures.has(t.fileId)).map((t: { fileId: string }) => ({ fileId: t.fileId, message: host.removalFailures.get(t.fileId)! })));
          return result;
        }
        case 'reveal_path': return api.reveal(args.path);
        case 'preview_path': throw new Error('测试视频暂不可预览');
        case 'plugin:dialog|open': return host.cancelDirectory ? null : args.options.title.startsWith('选择原片目录') ? '/录像' : '/片段';
        default: throw new Error(`Unexpected native command: ${command}`);
      }
    });
    await page.addInitScript(() => {
      (window as any).isTauri = true;
      (window as any).__TAURI_INTERNALS__ = {
        metadata: { currentWindow: { label: 'main' }, currentWebview: { label: 'main' } },
        invoke: (command: string, args: unknown) => (window as any).layoutTestInvoke(command, args),
        transformCallback: () => 1,
      };
      (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
    });
    await use(host);
    expect(errors, 'No uncaught exceptions or console errors').toEqual([]);
  },
});

test.beforeEach(async ({ page, host }) => {
  void host;
  await page.goto('/');
  await expect(page.getByTestId('file-row')).toHaveCount(50);
});

test('original deletion defaults to system trash and cancel never submits removal', async ({ page, host }) => {
  await page.getByTestId('file-row').nth(1).getByRole('button').click();
  const open = page.getByRole('button', { name: '删除原片', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('radio', { name: '移入系统回收站', exact: true })).toBeChecked();
  await expect(dialog).toContainText('本次原片合计');
  await expect(dialog.getByRole('button', { name: '确认移入回收站', exact: true })).toBeEnabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0); await expect(open).toBeFocused();
  expect(host.removals).toHaveLength(0);
  await expect(page.getByTestId('file-row').nth(1)).toContainText('已导出');
});

test('permanent deletion needs exact phrase and keeps exported clips available', async ({ page, host }) => {
  await page.getByTestId('file-row').nth(1).getByRole('button').click();
  await page.getByRole('button', { name: '删除原片', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('radio', { name: '永久删除原片', exact: true }).check();
  const confirm = dialog.getByRole('button', { name: '确认永久删除', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('textbox', { name: '输入“永久删除”以确认' }).fill('永久删除 ');
  await expect(confirm).toBeDisabled(); expect(host.removals).toHaveLength(0);
  await dialog.getByRole('textbox', { name: '输入“永久删除”以确认' }).fill('永久删除');
  await confirm.click(); await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('file-row').nth(1)).toContainText('原片已永久删除');
  expect(host.removals).toHaveLength(1);
  expect(host.removals[0]).toMatchObject({ targets: [{ fileId: 'demo-1', fingerprint: 'demo-fingerprint-1' }], mode: 'permanent', confirmation: '永久删除', reviewedEmpty: false });
  await expect(page.getByRole('button', { name: '原片', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '重新分析', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '恢复原片', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: '预览导出片段 1' }).click();
  await expect(page.getByText('正在预览片段 · 原片 00:24–01:01')).toBeVisible();
});

test('empty original needs manual review before trash and records the operation', async ({ page, host }) => {
  await page.getByTestId('file-row').nth(2).getByRole('button').click();
  await page.getByRole('button', { name: '删除原片', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: '确认移入回收站', exact: true });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('checkbox', { name: '我已人工查看并复核所有未检出人的原片' }).check();
  await confirm.click(); await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('file-row').nth(2)).toContainText('已移入回收站');
  expect(host.removals[0]).toMatchObject({ mode: 'trash', confirmation: '移入回收站', reviewedEmpty: true });
  await expect(page.getByText('请从系统回收站取回原片，再扫描目录。', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: '活动记录', exact: true }).click();
  await expect(page.getByText(/模拟移入系统回收站/)).toBeVisible();
});

test('batch original deletion reports partial failure and never resubmits successful files', async ({ page, host }) => {
  host.removalFailures.set('demo-2', '测试 NAS 不支持系统回收站；原片保留');
  for (const row of [0, 1, 2, 3, 4, 5]) await page.getByTestId('file-row').nth(row).getByRole('checkbox').check();
  await page.getByRole('button', { name: '删除原片 3', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('3 个原片');
  await dialog.getByRole('checkbox', { name: '我已人工查看并复核所有未检出人的原片' }).check();
  await dialog.getByRole('button', { name: '确认移入回收站', exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('2 个完成，1 个未完成');
  await expect(page.getByRole('alert')).toContainText('NAS 不支持');
  await expect(page.getByTestId('file-row').nth(1)).toContainText('已移入回收站');
  await expect(page.getByTestId('file-row').nth(2)).toContainText('未检出人');
  await expect(page.getByTestId('file-row').nth(5)).toContainText('已移入回收站');
  expect(host.removals).toHaveLength(1);
  await expect(page.getByTestId('file-row').nth(1).getByRole('checkbox')).not.toBeChecked();
  await expect(page.getByTestId('file-row').nth(2).getByRole('checkbox')).toBeChecked();
  await page.getByRole('button', { name: '删除原片 1', exact: true }).click();
  await expect(page.getByRole('dialog')).toContainText('1 个原片');
  await page.getByRole('dialog').getByRole('button', { name: '取消', exact: true }).click();
  expect(host.removals).toHaveLength(1);
});

test('failed deletion leaves confirmation open and preserves source state', async ({ page, host }) => {
  host.errors.set('remove_files', '测试回收站操作失败，原片已保留');
  await page.getByTestId('file-row').nth(1).getByRole('button').click();
  await page.getByRole('button', { name: '删除原片', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: '确认移入回收站', exact: true }).click();
  await expect(dialog.getByRole('alert')).toContainText('原片已保留');
  await dialog.getByRole('button', { name: '取消', exact: true }).click();
  await expect(page.getByTestId('file-row').nth(1)).toContainText('已导出');
});

type Frame = { scroll: number; boxes: Record<string, { x: number; y: number; width: number; height: number }> };
const shell = ['.sidebar', '.page-header', '.directory-section', '.overview', '.workspace-toolbar'];

async function stableAction(page: Page, label: string, selectors: string[], action: () => Promise<void>, checkHeight = false) {
  await page.evaluate(selectors => {
    const read = () => ({
      scroll: scrollY,
      boxes: Object.fromEntries(selectors.map(selector => {
        const rect = document.querySelector(selector)!.getBoundingClientRect();
        return [selector, { x: rect.x, y: rect.y, width: rect.width, height: rect.height }];
      })),
    });
    const frames = [read()];
    let request: number;
    const record = () => { frames.push(read()); request = requestAnimationFrame(record); };
    request = requestAnimationFrame(record);
    (window as any).finishLayoutCheck = () => { cancelAnimationFrame(request); frames.push(read()); return frames; };
  }, selectors);
  await action();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const frames: Frame[] = await page.evaluate(() => (window as any).finishLayoutCheck());
  expect(frames.length).toBeGreaterThan(2);
  const first = frames[0];
  for (const frame of frames) {
    expect(Math.abs(frame.scroll - first.scroll), `${label}: page scroll`).toBeLessThanOrEqual(1);
    for (const selector of selectors) {
      for (const key of checkHeight ? ['x', 'y', 'width', 'height'] as const : ['x', 'y', 'width'] as const) {
        expect(Math.abs(frame.boxes[selector][key] - first.boxes[selector][key]), `${label}: ${selector} ${key}`).toBeLessThanOrEqual(1);
      }
    }
  }
}

async function stableClick(page: Page, target: Locator, selectors: string[], after?: () => Promise<void>, checkHeight = false) {
  await target.scrollIntoViewIfNeeded();
  await stableAction(page, await target.getAttribute('aria-label') ?? await target.innerText(), selectors, async () => {
    await target.click();
    await after?.();
  }, checkHeight);
}

async function dismissNotice(page: Page, selectors = shell) {
  const dismiss = page.getByRole('button', { name: '关闭操作提示' });
  if (await dismiss.count()) await stableClick(page, dismiss, selectors, async () => { await expect(dismiss).toHaveCount(0); });
}

test('directory drafts and saving preserve the surrounding layout', async ({ page, host }) => {
  host.reset(false);
  await page.reload();
  await expect(page.getByText('把录像目录加入工作空间')).toBeVisible();
  for (const name of ['选择原片目录', '选择片段输出目录']) {
    await stableClick(page, page.getByRole('button', { name, exact: true }), shell);
  }
  await stableClick(page, page.getByRole('button', { name: '保存目录配置' }), shell, async () => {
    await expect(page.getByText('配置已保存 · 原片与输出分开存放')).toBeVisible();
  });
  await dismissNotice(page);
});

test('pending scan, analysis, pause and feedback keep the page still', async ({ page }) => {
  await stableClick(page, page.getByRole('button', { name: '扫描目录', exact: true }), shell, async () => {
    await expect(page.getByText('扫描目录已提交。', { exact: true })).toBeVisible();
  });
  await dismissNotice(page);
  const checkbox = page.getByTestId('file-row').nth(4).getByRole('checkbox');
  await checkbox.check();
  await stableClick(page, page.getByRole('button', { name: '分析已选 1 个' }), shell, async () => {
    await expect(page.getByRole('button', { name: '暂停处理' })).toBeVisible();
    await expect(page.getByText('开始分析已提交。', { exact: true })).toBeVisible();
  });
  await stableClick(page, page.getByRole('button', { name: '暂停处理' }), shell, async () => {
    await expect(page.getByRole('button', { name: '分析已选 1 个' })).toBeVisible();
    await expect(page.getByText(/已请求暂停/)).toBeVisible();
  });
  await dismissNotice(page);
});

test('success notices close automatically while errors remain available', async ({ page, host }) => {
  await page.clock.install();
  await page.getByRole('button', { name: '扫描目录', exact: true }).click();
  const notice = page.getByText('扫描目录已提交。', { exact: true });
  await expect(notice).toBeVisible();
  await page.clock.fastForward(4000);
  await expect(notice).toBeVisible();
  await page.clock.fastForward(1200);
  await expect(notice).toHaveCount(0);

  host.errors.set('scan_source', '录像目录暂不可用');
  await page.getByRole('button', { name: '扫描目录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('录像目录暂不可用');
  await page.clock.fastForward(6000);
  await expect(page.getByRole('alert')).toContainText('录像目录暂不可用');
  await page.getByRole('button', { name: '关闭错误提示' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('the primary action stays readable as the workspace becomes ready', async ({ page, host }) => {
  host.reset(false);
  await page.reload();
  await page.emulateMedia({ colorScheme: 'light' });
  await page.getByRole('button', { name: /^外观：/ }).click();
  await page.getByRole('menuitemradio', { name: '暗黑模式', exact: true }).click();
  for (const name of ['选择原片目录', '选择片段输出目录', '保存目录配置']) {
    await page.getByRole('button', { name, exact: true }).click();
  }
  await page.evaluate(() => {
    const contrasts: number[] = [];
    const luminance = (color: string) => color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
      const v = value / 255;
      return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
    }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    let frame: number;
    const record = () => {
      const button = document.querySelector<HTMLButtonElement>('[data-testid="analysis-action"]');
      if (button && !button.disabled) {
        const style = getComputedStyle(button);
        const a = luminance(style.color), b = luminance(style.backgroundColor);
        contrasts.push((Math.max(a, b) + .05) / (Math.min(a, b) + .05));
      }
      frame = requestAnimationFrame(record);
    };
    record();
    (window as any).finishContrastCheck = () => { cancelAnimationFrame(frame); return contrasts; };
  });
  await page.locator('.toolbar-actions').getByRole('button', { name: '扫描目录', exact: true }).click();
  await expect(page.getByRole('button', { name: '开始分析', exact: true })).toBeEnabled();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const contrasts: number[] = await page.evaluate(() => (window as any).finishContrastCheck());
  expect(contrasts.length).toBeGreaterThan(2);
  expect(Math.min(...contrasts)).toBeGreaterThanOrEqual(4.5);
});

test('native window appearance follows system, manual and restored automatic choices', async ({ page, host }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await expect.poll(() => host.windowBackgrounds.at(-1)).toBe('#f6f6f7');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(() => host.windowBackgrounds.at(-1)).toBe('#1c1c1e');
  const trigger = page.getByRole('button', { name: /^外观：/ });
  const choose = async (name: string) => {
    await stableClick(page, trigger, shell);
    await stableClick(page, page.getByRole('menuitemradio', { name, exact: true }), shell);
    await expect(trigger).toBeFocused();
  };
  await choose('明亮模式');
  await expect.poll(() => host.windowBackgrounds.at(-1)).toBe('#f6f6f7');
  await expect.poll(() => host.windowThemes.at(-1)).toBe('light');
  await page.emulateMedia({ colorScheme: 'light' });
  await choose('暗黑模式');
  await expect.poll(() => host.windowBackgrounds.at(-1)).toBe('#1c1c1e');
  await expect.poll(() => host.windowThemes.at(-1)).toBe('dark');
  await choose('跟随系统');
  await expect.poll(() => host.windowThemes.at(-1)).toBe(null);
  await expect.poll(() => host.windowBackgrounds.at(-1)).toBe('#f6f6f7');
  await page.emulateMedia({ colorScheme: 'dark' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect.poll(() => host.windowBackgrounds.at(-1)).toBe('#1c1c1e');
});

test('selection, page changes and empty filters preserve both workspace panels', async ({ page }) => {
  const anchors = [...shell, '.library', '.table-scroll', '.review', '.pagination'];
  const checkbox = page.getByTestId('file-row').first().getByRole('checkbox');
  await checkbox.scrollIntoViewIfNeeded();
  await stableAction(page, 'select a recording', anchors, () => checkbox.check(), true);
  await stableClick(page, page.getByRole('button', { name: '清空', exact: true }), anchors, undefined, true);
  await stableClick(page, page.getByRole('button', { name: '下一页', exact: true }), anchors, async () => {
    await expect(page.getByTestId('file-row')).toHaveCount(17);
  }, true);
  await stableClick(page, page.getByRole('button', { name: '上一页', exact: true }), anchors, async () => {
    await expect(page.getByTestId('file-row')).toHaveCount(50);
  }, true);
  const search = page.getByRole('textbox', { name: '搜索录像' });
  await search.scrollIntoViewIfNeeded();
  await stableAction(page, 'empty search results', anchors, async () => {
    await search.fill('no-matching-recording');
    await expect(page.getByText('没有匹配的录像')).toBeVisible();
  }, true);
  await stableClick(page, page.getByRole('button', { name: '重置筛选' }), anchors, undefined, true);
  await search.fill('门口');
  await stableClick(page, page.getByRole('button', { name: '清空搜索' }), anchors, async () => {
    await expect(page.getByTestId('file-row')).toHaveCount(50);
  }, true);
});

test('settings draft, validation, save and discard preserve layout at the sticky footer', async ({ page }) => {
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  const anchors = ['.sidebar', '.page-header', '.directory-section', '.settings-summary-grid', '.settings-grid', '.settings-save'];
  await page.getByRole('spinbutton', { name: '自动扫描间隔', exact: true }).scrollIntoViewIfNeeded();
  await stableAction(page, 'edit settings', anchors, () => page.getByRole('spinbutton', { name: '自动扫描间隔', exact: true }).fill('4'));
  await stableClick(page, page.getByRole('button', { name: '保存配置', exact: true }), anchors, async () => {
    await expect(page.getByRole('alert')).toContainText('5–3600');
  });
  await stableClick(page, page.getByRole('button', { name: '关闭错误提示' }), anchors);
  await page.getByRole('spinbutton', { name: '自动扫描间隔', exact: true }).fill('30');
  await page.getByRole('switch', { name: '自动扫描与分析' }).check();
  await stableClick(page, page.getByRole('button', { name: '保存配置', exact: true }), anchors, async () => {
    await expect(page.getByRole('button', { name: '保存配置', exact: true })).toBeDisabled();
    await expect(page.getByText('配置已保存。检测参数改变后，现有结果会重新排队分析。')).toBeVisible();
  });
  await dismissNotice(page, anchors);
  await page.getByRole('spinbutton', { name: '前置保留', exact: true }).fill('8');
  await stableClick(page, page.getByRole('button', { name: '撤销更改', exact: true }), anchors, async () => {
    await expect(page.getByRole('spinbutton', { name: '前置保留', exact: true })).toHaveValue('5');
  });
  await stableClick(page, page.getByRole('button', { name: '打开应用数据目录', exact: true }), anchors);
});

test('all dropdowns preserve layout with classic scrollbars and keyboard dismissal', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 });
  await page.addStyleTag({ content: '::-webkit-scrollbar { width: 16px; height: 16px; }' });
  for (const [navigation, names] of [
    ['录像库', ['筛选状态']],
    ['处理设置', ['同时分析', '导出模式']],
    ['活动记录', ['筛选活动级别']],
  ] as const) {
    await page.getByRole('button', { name: navigation, exact: true }).click();
    const appearance = page.getByRole('button', { name: /^外观：/ });
    await stableClick(page, appearance, ['.sidebar', '.page-header', '.main-content'], async () => {
      await expect(page.getByRole('menu', { name: /^外观：/ })).toBeVisible();
    });
    await stableAction(page, 'dismiss appearance', ['.sidebar', '.page-header', '.main-content'], async () => {
      await page.keyboard.press('Escape');
      await expect(page.getByRole('menu')).toHaveCount(0);
      await expect(appearance).toBeFocused();
    });
    for (const name of names) {
      const target = page.getByRole('combobox', { name, exact: true });
      await stableClick(page, target, ['.sidebar', '.page-header', '.main-content'], async () => {
        await expect(page.getByRole('listbox')).toBeVisible();
      });
      await stableAction(page, `dismiss ${name}`, ['.sidebar', '.page-header', '.main-content'], async () => {
        await page.keyboard.press('Escape');
        await expect(page.getByRole('listbox')).toHaveCount(0);
        await expect(target).toBeFocused();
      });
    }
  }
});

test('review and confirmation controls preserve page scroll and keyboard focus', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 });
  const anchors = [...shell, '.library', '.review'];
  for (const row of [0, 1, 2, 3, 5]) {
    await stableClick(page, page.getByTestId('file-row').nth(row).getByRole('button'), anchors, undefined, true);
    if (row === 1) {
      await stableClick(page, page.getByRole('button', { name: '预览导出片段 2' }), anchors, undefined, true);
      await stableClick(page, page.getByRole('button', { name: '原片', exact: true }), anchors, undefined, true);
    }
    if (row !== 2 && row !== 5) continue;
    const trigger = page.getByRole('button', { name: row === 2 ? '移入隔离区' : '恢复原片', exact: true });
    for (const cancel of ['Escape', '取消', '关闭确认窗口']) {
      await stableClick(page, trigger, anchors, async () => { await expect(page.getByRole('dialog')).toBeVisible(); }, true);
      await stableAction(page, `cancel dialog with ${cancel}`, anchors, async () => {
        if (cancel === 'Escape') await page.keyboard.press('Escape');
        else await page.getByRole('dialog').getByRole('button', { name: cancel, exact: true }).click();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await expect(trigger).toBeFocused();
      }, true);
    }
  }
});

test('partially visible confirmation buttons do not scroll the background', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 });
  await page.getByTestId('file-row').nth(2).getByRole('button').click();
  const trigger = page.getByRole('button', { name: '移入隔离区', exact: true });
  await trigger.evaluate(element => {
    const rect = element.getBoundingClientRect();
    scrollTo(0, rect.bottom + scrollY - innerHeight - 12);
  });
  const box = (await trigger.boundingBox())!;
  expect(box.y + box.height).toBeGreaterThan(720);
  await stableAction(page, 'open from a partly visible button', shell, async () => {
    await page.mouse.click(box.x + box.width / 2, 718);
    await expect(page.getByRole('dialog')).toBeVisible();
  });
  await stableAction(page, 'restore focus without scrolling', shell, async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(trigger).toBeFocused();
  });
});

test('activity pagination, filtering and recording links preserve the page frame', async ({ page, host }) => {
  host.reset(true, 67);
  await page.reload();
  await page.getByRole('button', { name: '活动记录', exact: true }).click();
  const anchors = ['.sidebar', '.page-header', '.activity-page', '.pagination'];
  await stableClick(page, page.getByRole('button', { name: '下一页', exact: true }), anchors, async () => {
    await expect(page.locator('.activity-item')).toHaveCount(17);
  }, true);
  await stableClick(page, page.getByRole('button', { name: '上一页', exact: true }), anchors, async () => {
    await expect(page.locator('.activity-item')).toHaveCount(50);
  }, true);
  await page.getByRole('combobox', { name: '筛选活动级别' }).click();
  await stableClick(page, page.getByRole('option', { name: '错误', exact: true }), anchors, async () => {
    await expect(page.getByText('暂无错误记录')).toBeVisible();
    await expect(page.getByRole('listbox')).toHaveCount(0);
  }, true);
  await page.getByRole('combobox', { name: '筛选活动级别' }).click();
  await page.getByRole('option', { name: '全部记录', exact: true }).click();
  await page.getByRole('button', { name: '查看录像', exact: true }).first().click();
  await expect(page.getByRole('button', { name: '录像库', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByTestId('file-row').first().getByRole('button')).toHaveAttribute('aria-pressed', 'true');
});

test('native activity shows the newest records before older pages', async ({ page, host }) => {
  host.reset(true, 67);
  await page.reload();
  await page.getByRole('button', { name: '活动记录', exact: true }).click();
  const records = page.locator('.activity-item p');
  await expect(records.first()).toHaveText('测试操作记录 67');
  await expect(records.last()).toHaveText('测试操作记录 18');
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(records.first()).toHaveText('测试操作记录 17');
  await expect(records.last()).toHaveText('测试操作记录 1');

  await page.getByRole('combobox', { name: '筛选活动级别' }).click();
  await page.getByRole('option', { name: '信息', exact: true }).click();
  await expect(records).toHaveCount(34);
  await expect(records.first()).toHaveText('测试操作记录 67');
  await expect(records.last()).toHaveText('测试操作记录 1');
});

test('new and repeated activity appears at the top after a snapshot poll', async ({ page, host }) => {
  host.reset(true, 67);
  await page.reload();
  await page.getByRole('button', { name: '活动记录', exact: true }).click();
  await expect(page.locator('.activity-item')).toHaveCount(50);
  host.activity.push({ id: 'new-analysis', at: '2026-12-25T10:00:00Z', level: 'success', message: '分析完成：测试录像', fileId: 'demo-0' });
  await expect(page.locator('.activity-item p').first()).toHaveText('分析完成：测试录像');
  host.activity.push(
    { id: 'first-export', at: '2026-12-25T10:01:00Z', level: 'success', message: '保留片段已验证导出：测试录像', fileId: 'demo-0' },
    { id: 'repeat-export', at: '2026-12-25T10:02:00Z', level: 'success', message: '保留片段已验证导出：测试录像', fileId: 'demo-0' },
  );
  await expect(page.locator('.activity-item p').filter({ hasText: '保留片段已验证导出：测试录像' })).toHaveCount(2);
  await expect(page.locator('.activity-item time').first()).toHaveAttribute('datetime', '2026-12-25T10:02:00Z');
});

test('export, retry, preview, Finder errors and reconnect keep the surrounding page still', async ({ page, host }) => {
  const anchors = [...shell, '.library', '.review'];
  await stableClick(page, page.getByRole('button', { name: '重试预览', exact: true }), anchors, undefined, true);
  host.errors.set('reveal_path', '无法定位测试文件。');
  await stableClick(page, page.getByRole('button', { name: '在 Finder 中显示原片', exact: true }), anchors, async () => {
    await expect(page.getByRole('alert')).toContainText('无法定位测试文件。');
  }, true);
  await stableClick(page, page.getByRole('button', { name: '关闭错误提示' }), anchors, undefined, true);
  await stableClick(page, page.getByRole('button', { name: '导出当前录像', exact: true }), anchors, async () => {
    await expect(page.getByText('导出片段已提交。', { exact: true })).toBeVisible();
  }, true);
  await stableClick(page, page.getByRole('button', { name: '暂停处理' }), anchors, async () => {
    await expect(page.getByText('已请求暂停，正在结束当前任务。当前文件下次从头处理。', { exact: true })).toBeVisible();
  }, true);
  await dismissNotice(page, anchors);
  await stableClick(page, page.getByRole('button', { name: '重新分析', exact: true }), anchors, async () => {
    await expect(page.getByText('重新分析已提交。', { exact: true })).toBeVisible();
  }, true);
  await stableClick(page, page.getByRole('button', { name: '暂停处理' }), anchors, async () => {
    await expect(page.getByText('已请求暂停，正在结束当前任务。当前文件下次从头处理。', { exact: true })).toBeVisible();
  }, true);
  await dismissNotice(page, anchors);
  host.offline = true;
  await stableAction(page, 'connection failure', anchors, async () => {
    await expect(page.getByRole('button', { name: '立即重连' })).toBeVisible();
  }, true);
  await stableClick(page, page.getByRole('button', { name: '立即重连' }), anchors, async () => {
    await expect(page.getByRole('button', { name: '立即重连' })).toBeVisible();
  }, true);
  host.offline = false;
  await stableAction(page, 'automatic reconnection', anchors, async () => {
    await expect(page.getByRole('button', { name: '立即重连' })).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
  }, true);
});

test('bulk selection, export, confirmed quarantine and restore preserve the workspace', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 });
  const anchors = [...shell, '.library', '.table-scroll', '.review'];
  const all = page.getByRole('checkbox', { name: '选择本页录像', exact: true });
  await all.scrollIntoViewIfNeeded();
  await stableAction(page, 'select the visible page', anchors, () => all.check(), true);
  await stableClick(page, page.getByRole('button', { name: '清空', exact: true }), anchors, undefined, true);
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  await stableClick(page, page.getByRole('button', { name: '导出已选（1个录像）', exact: true }), anchors, async () => {
    await expect(page.getByText('导出片段已提交。', { exact: true })).toBeVisible();
  }, true);
  await stableClick(page, page.getByRole('button', { name: '暂停处理' }), anchors, async () => {
    await expect(page.getByText('已请求暂停，正在结束当前任务。当前文件下次从头处理。', { exact: true })).toBeVisible();
  }, true);
  await dismissNotice(page, anchors);
  await page.getByRole('button', { name: '清空', exact: true }).click();
  await page.getByTestId('file-row').nth(2).getByRole('checkbox').check();
  await stableClick(page, page.getByRole('button', { name: '隔离 1', exact: true }), anchors, async () => {
    await expect(page.getByRole('dialog')).toBeVisible();
  }, true);
  await page.getByRole('dialog').getByRole('textbox').fill('移入隔离区');
  await stableClick(page, page.getByRole('dialog').getByRole('button', { name: '确认移入隔离区' }), anchors, async () => {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('file-row').nth(2)).toContainText('已隔离');
  }, true);
  await dismissNotice(page, anchors);
  await stableClick(page, page.getByRole('button', { name: '恢复 1', exact: true }), anchors, async () => {
    await expect(page.getByRole('dialog')).toBeVisible();
  }, true);
  await stableClick(page, page.getByRole('dialog').getByRole('button', { name: '确认恢复原片' }), anchors, async () => {
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(page.getByTestId('file-row').nth(2)).toContainText('未检出人');
  }, true);
});

function pendingExportFiles(extraPending: number[] = [50, 66]) {
  const files = demoFiles('/录像', '/片段', '2026-12-24T10:00:00Z');
  for (const file of files.slice(6)) {
    Object.assign(file, { status: 'queued', segments: [], duration: null, fps: null, width: null, height: null,
      analyzedFrames: 0, totalFrames: 0, analysisSeconds: 0, processedAt: null });
  }
  for (const index of extraPending) {
    files[index] = { ...files[0], id: `demo-${index}`, name: files[index].name, path: files[index].path, relativePath: files[index].relativePath };
  }
  return files;
}

test('bulk export is visible above the library and includes pending recordings across pages and filters', async ({ page, host }) => {
  host.reset(true, 0, pendingExportFiles());
  await page.reload();
  const button = page.locator('.toolbar-actions').getByRole('button', { name: '批量导出（3个录像）', exact: true });
  await expect(button).toBeEnabled();
  const buttonBox = (await button.boundingBox())!;
  const libraryBox = (await page.locator('.library').boundingBox())!;
  expect(buttonBox.y + buttonBox.height).toBeLessThan(libraryBox.y);
  await page.getByRole('textbox', { name: '搜索录像' }).fill('does-not-exist');
  await expect(page.getByTestId('file-row')).toHaveCount(0);
  await expect(button).toHaveAccessibleDescription(/全部待导出录像.*其他页/);
  await button.click();
  await expect.poll(() => host.exports).toEqual([['demo-0', 'demo-50', 'demo-66']]);
  await expect(page.getByRole('button', { name: '暂停处理', exact: true })).toBeVisible();
  await expect(page.getByTestId('bulk-export')).toBeDisabled();
});

test('bulk export uses eligible selected recordings across pages and skips unselected recordings', async ({ page, host }) => {
  host.reset(true, 0, pendingExportFiles());
  await page.reload();
  for (const index of [0, 1, 2]) await page.getByTestId('file-row').nth(index).getByRole('checkbox').check();
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  const button = page.getByRole('button', { name: '导出已选（3个录像）', exact: true });
  await expect(button).toHaveAccessibleDescription(/已选 4 个录像.*3 个.*可导出/);
  await page.screenshot({ path: `artifacts/bulk-export/${test.info().project.name}-selected.png`, fullPage: true });
  await button.click();
  await expect.poll(() => host.exports).toEqual([['demo-0', 'demo-1', 'demo-50']]);
});

test('an ineligible export selection stays disabled until the selection is cleared', async ({ page, host }) => {
  host.reset(true, 0, pendingExportFiles([]));
  await page.reload();
  await page.getByTestId('file-row').nth(2).getByRole('checkbox').check();
  await expect(page.getByRole('button', { name: '导出已选（0个录像）', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '清空', exact: true }).click();
  await expect(page.getByRole('button', { name: '批量导出（1个录像）', exact: true })).toBeEnabled();
});

test('exporting the current recording stays distinct from the default bulk export', async ({ page, host }) => {
  host.reset(true, 0, pendingExportFiles([]));
  await page.reload();
  await page.getByTestId('file-row').nth(1).getByRole('button').click();
  const single = page.getByRole('button', { name: '再次导出当前录像', exact: true });
  await expect(page.getByRole('button', { name: '批量导出（1个录像）', exact: true })).toBeEnabled();
  await single.click();
  await expect.poll(() => host.exports).toEqual([['demo-1']]);
});

test('completed recordings leave the bulk export visible with an explanation for retrying', async ({ page, host }) => {
  const files = pendingExportFiles([]);
  files[0].status = 'exported';
  host.reset(true, 0, files);
  await page.reload();
  const button = page.getByRole('button', { name: '批量导出（0个录像）', exact: true });
  await expect(button).toBeVisible();
  await expect(button).toBeDisabled();
  await expect(button).toHaveAccessibleDescription(/暂无待导出录像.*勾选.*再次导出/);
  await page.getByTestId('file-row').nth(1).getByRole('checkbox').check();
  await expect(page.getByRole('button', { name: '导出已选（1个录像）', exact: true })).toBeEnabled();
});

async function startUsageTour(page: Page) {
  await page.getByRole('button', { name: '使用引导', exact: true }).click({ timeout: 3000 });
  await expect(page.locator('.driver-popover-title')).toHaveText('选择原片目录');
}

async function tourNext(page: Page, title: string) {
  await page.locator('.driver-popover-next-btn').click();
  await expect(page.locator('.driver-popover-title')).toHaveText(title);
}

async function reachTourAnalysis(page: Page) {
  await startUsageTour(page);
  await tourNext(page, '选择输出目录');
  await tourNext(page, '保存目录配置');
  await tourNext(page, '扫描录像目录');
  await tourNext(page, '分析人物时段');
}

test('usage tour follows successful actions and waits for analysis and export completion', async ({ page, host }) => {
  test.setTimeout(60000);
  host.reset(false);
  await page.reload();
  await startUsageTour(page);
  await expect(page.locator('.driver-active-element')).toHaveAttribute('data-tour', 'source-directory');
  await expect(page.locator('.driver-popover-next-btn')).toBeDisabled();
  await page.getByRole('button', { name: '选择原片目录', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('选择输出目录');
  await page.getByRole('button', { name: '选择片段输出目录', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('保存目录配置');
  await page.getByRole('button', { name: '保存目录配置', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('扫描录像目录');
  await page.getByRole('group', { name: '扫描、分析与导出' }).getByRole('button', { name: '扫描目录', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('分析人物时段');
  await page.getByTestId('file-row').nth(4).getByRole('checkbox').check();
  await page.getByTestId('analysis-action').click();
  await expect(page.getByTestId('analysis-action')).toHaveText('暂停处理');
  await expect(page.locator('.driver-popover-title')).toHaveText('分析人物时段');
  await expect(page.locator('.driver-popover-next-btn')).toBeDisabled();
  await expect(page.locator('.driver-popover-title')).toHaveText('打开录像复核', { timeout: 12000 });
  await page.getByTestId('file-row').nth(4).getByRole('button').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('查看保留片段');
  await expect(page.locator('.driver-active-element')).toHaveAttribute('aria-label', '录像复核');
  await tourNext(page, '批量导出片段');
  await expect(page.locator('.driver-active-element')).toHaveAttribute('data-testid', 'bulk-export');
  await page.getByTestId('bulk-export').click();
  await expect.poll(() => host.exports).toEqual([['demo-4']]);
  await expect(page.locator('.driver-popover-title')).toHaveText('批量导出片段');
  await expect(page.locator('.driver-popover-title')).toHaveText('查看输出位置', { timeout: 12000 });
  await page.locator('.driver-popover-next-btn').click();
  await expect(page.locator('.driver-popover')).toHaveCount(0);
  await expect(page.locator('.driver-active-element')).toHaveCount(0);
  await expect(page.getByTestId('file-row').nth(4).getByRole('checkbox')).toBeChecked();
});

test('usage tour stays on cancelled directory selection and failed saves', async ({ page, host }) => {
  host.reset(false);
  host.cancelDirectory = true;
  await page.reload();
  await startUsageTour(page);
  await page.getByRole('button', { name: '选择原片目录', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('选择原片目录');
  await expect(page.locator('.driver-popover-next-btn')).toBeDisabled();
  host.cancelDirectory = false;
  await page.getByRole('button', { name: '选择原片目录', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('选择输出目录');
  await page.getByRole('textbox', { name: '片段输出目录路径' }).fill('/片段');
  await tourNext(page, '保存目录配置');
  host.errors.set('update_settings', '测试保存失败');
  await page.getByRole('button', { name: '保存目录配置', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('测试保存失败');
  await expect(page.locator('.driver-popover-title')).toHaveText('保存目录配置');
  await expect(page.locator('.driver-popover-next-btn')).toBeDisabled();
  host.errors.delete('update_settings');
  await page.getByRole('button', { name: '保存目录配置', exact: true }).click();
  await expect(page.locator('.driver-popover-title')).toHaveText('扫描录像目录');
});

test('usage tour reuses current settings and leaves failed scan and export available to retry', async ({ page, host }) => {
  test.setTimeout(45000);
  await startUsageTour(page);
  await expect(page.locator('.driver-popover-next-btn')).toHaveText('使用当前目录');
  await tourNext(page, '选择输出目录');
  await tourNext(page, '保存目录配置');
  await tourNext(page, '扫描录像目录');
  host.errors.set('scan_source', '测试扫描失败');
  await page.getByRole('button', { name: '扫描目录', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('测试扫描失败');
  await expect(page.locator('.driver-popover-title')).toHaveText('扫描录像目录');
  await tourNext(page, '分析人物时段');
  await tourNext(page, '打开录像复核');
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  await page.getByTestId('file-row').first().getByRole('button').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('查看保留片段');
  await tourNext(page, '批量导出片段');
  host.errors.set('export_files', '测试导出失败');
  await page.getByTestId('bulk-export').click();
  await expect(page.getByRole('alert')).toContainText('测试导出失败');
  await expect(page.locator('.driver-popover-title')).toHaveText('批量导出片段');
  await expect(page.locator('.driver-popover-next-btn')).toBeDisabled();
  await page.getByRole('button', { name: '关闭错误提示', exact: true }).click({ timeout: 1500 });
  await expect(page.getByRole('alert')).toHaveCount(0);
  host.errors.delete('export_files');
  await page.getByTestId('bulk-export').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('查看输出位置', { timeout: 12000 });
});

test('usage tour closes cleanly with the keyboard and can restart without changing selections', async ({ page }) => {
  await page.getByTestId('file-row').first().getByRole('checkbox').check();
  await page.getByRole('button', { name: '处理设置', exact: true }).click();
  await startUsageTour(page);
  await page.locator('.driver-popover-close-btn').focus();
  await page.keyboard.press('Escape');
  await expect(page.locator('.driver-popover')).toHaveCount(0);
  await expect(page.locator('.driver-active-element')).toHaveCount(0);
  await expect(page.locator('body')).not.toHaveClass(/driver-active/);
  await expect(page.getByRole('button', { name: '使用引导', exact: true })).toBeFocused();
  await expect(page.getByTestId('file-row').first().getByRole('checkbox')).toBeChecked();
  await startUsageTour(page);
  await page.getByRole('button', { name: '退出使用引导', exact: true }).click();
  await expect(page.locator('.driver-popover')).toHaveCount(0);
});

test('usage tour stays within the compact dark viewport and allows existing review', async ({ page }) => {
  await page.setViewportSize({ width: 1060, height: 720 });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await reachTourAnalysis(page);
  await tourNext(page, '打开录像复核');
  await page.getByTestId('file-row').first().getByRole('button').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('查看保留片段');
  const popover = page.locator('.driver-popover');
  await expect(popover).toHaveCSS('opacity', '1');
  const rect = await popover.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.y).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(1060);
  expect(rect!.y + rect!.height).toBeLessThanOrEqual(720);
  await expect(popover).toHaveCSS('background-color', 'rgb(52, 52, 55)');
  await page.screenshot({ path: `artifacts/usage-tour/${test.info().project.name}-compact-dark.png` });
});

test('usage tour advances after analyzing all pending recordings without a selection', async ({ page, host }) => {
  host.reset(true, 0, [demoFiles('/录像', '/片段', '2026-12-24T10:00:00Z')[4]]);
  await page.reload();
  await reachTourAnalysis(page);
  await expect(page.locator('.driver-popover-next-btn')).toBeDisabled();
  await page.getByTestId('analysis-action').click();
  await expect(page.locator('.driver-popover-title')).toHaveText('打开录像复核', { timeout: 11000 });
  await expect(page.getByRole('checkbox', { name: '选择本页录像', exact: true })).not.toBeChecked();
});
