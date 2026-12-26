import { test as base, expect } from '@playwright/test';
import { emptyDemoSnapshot } from '../src/demo';
import type { DesktopEvent } from '../src/bridge';

const idle: DesktopEvent = { sequence: 0, page: null, notice: null, error: null };
const test = base.extend<{ menuHost: { latest: DesktopEvent; delay: number; commands: string[] } }>({
  menuHost: async ({ page }, use) => {
    const host = { latest: idle, delay: 0, commands: [] as string[] };
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
    await page.exposeFunction('menuHostInvoke', async (command: string) => {
      host.commands.push(command);
      if (command === 'get_snapshot') return emptyDemoSnapshot();
      if (command === 'get_desktop_event') {
        const latest = host.latest;
        if (host.delay) await new Promise(resolve => setTimeout(resolve, host.delay));
        return latest;
      }
      throw new Error(`Unexpected menu command: ${command}`);
    });
    await page.addInitScript(() => {
      const callbacks = new Map<number, (event: unknown) => void>();
      const subscriptions = new Map<number, number>();
      let id = 0;
      (window as any).__TAURI_INTERNALS__ = {
        transformCallback: (callback: (event: unknown) => void) => { callbacks.set(++id, callback); return id; },
        invoke: (command: string, args: Record<string, any>) => {
          if (command === 'plugin:event|listen') { subscriptions.set(++id, args.handler); return Promise.resolve(id); }
          if (command === 'plugin:event|unlisten') { subscriptions.delete(args.eventId); return Promise.resolve(null); }
          return (window as any).menuHostInvoke(command, args);
        },
      };
      (window as any).__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_event: string, eventId: number) => subscriptions.delete(eventId) };
      (window as any).dispatchMenuEvent = (payload: unknown) => {
        for (const [eventId, handler] of subscriptions) callbacks.get(handler)!({ event: 'personcut:desktop', id: eventId, payload });
      };
    });
    await use(host);
    expect(errors).toEqual([]);
  },
});

test('a menu action chosen during startup opens the requested page', async ({ page, menuHost }) => {
  menuHost.latest = { ...idle, sequence: 1, page: 'settings' };
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '处理设置', level: 1, exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '处理设置', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('native navigation preserves an unsaved directory draft', async ({ page, menuHost }) => {
  void menuHost;
  await page.goto('/');
  const source = page.getByRole('textbox', { name: '原片目录路径' });
  await source.fill('/我的未保存草稿');
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 1, page: 'settings' });
  await expect(page.getByRole('heading', { name: '处理设置', level: 1, exact: true })).toBeVisible();
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 2, page: 'activity' });
  await expect(page.getByRole('heading', { name: '活动记录', level: 1, exact: true })).toBeVisible();
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 3, page: 'library' });
  await expect(source).toHaveValue('/我的未保存草稿');
  expect(menuHost.commands.every(command => ['get_snapshot', 'get_desktop_event'].includes(command))).toBe(true);
});

test('live actions win over an older startup response', async ({ page, menuHost }) => {
  menuHost.latest = { ...idle, sequence: 1, page: 'settings' };
  menuHost.delay = 400;
  await page.goto('/');
  await expect.poll(() => menuHost.commands.includes('get_desktop_event')).toBe(true);
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 2, page: 'activity' });
  await expect(page.getByRole('heading', { name: '活动记录', level: 1, exact: true })).toBeVisible();
  await page.waitForTimeout(450);
  await expect(page.getByRole('heading', { name: '活动记录', level: 1, exact: true })).toBeVisible();
});

test('native task errors and successes appear without replaying older messages', async ({ page, menuHost }) => {
  void menuHost;
  await page.goto('/');
  await expect(page.getByRole('heading', { name: '留下美好时光', level: 1, exact: true })).toBeVisible();
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 2, error: 'NAS 目录已断开' });
  await expect(page.getByRole('alert')).toContainText('NAS 目录已断开');
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 3, notice: '录像目录扫描完成。' });
  await expect(page.getByText('录像目录扫描完成。', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 2, error: 'NAS 目录已断开' });
  await expect(page.getByRole('alert')).toHaveCount(0);
});

for (const nextNotice of ['录像目录扫描完成。', '片段导出完成。']) {
  test(`a fresh menu notice gets its full display time: ${nextNotice}`, async ({ page, menuHost }) => {
    void menuHost;
    await page.goto('/');
    await expect(page.getByRole('heading', { name: '留下美好时光', level: 1, exact: true })).toBeVisible();
    await page.clock.install();
    await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 1, notice: '录像目录扫描完成。' });
    await expect(page.getByText('录像目录扫描完成。', { exact: true })).toBeVisible();
    await page.clock.fastForward(4000);
    await page.evaluate(event => (window as any).dispatchMenuEvent(event), { ...idle, sequence: 2, notice: nextNotice });
    await expect(page.getByText(nextNotice, { exact: true })).toBeVisible();
    await page.clock.fastForward(1200);
    await expect(page.getByText(nextNotice, { exact: true })).toBeVisible();
    await page.clock.fastForward(4000);
    await expect(page.getByRole('button', { name: '关闭操作提示' })).toHaveCount(0);
  });
}
