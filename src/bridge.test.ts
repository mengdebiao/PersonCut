import { describe, expect, it } from 'vitest';
import { createNativeBridge, type Invoke } from './bridge';
import { emptyDemoSnapshot } from './demo';

describe('native IPC contract', () => {
  it('maps shared camelCase command payloads including optional start selection', async () => {
    const calls: [string, Record<string, unknown> | undefined][] = [];
    const snapshot = emptyDemoSnapshot();
    const request: Invoke = async <T>(command: string, args?: Record<string, unknown>) => { calls.push([command, args]); return snapshot as T; };
    const api = createNativeBridge(request);
    expect(api.mode).toBe('native');
    await api.getSnapshot(); await api.updateSettings(snapshot.settings); await api.scan();
    await api.start(); await api.start(['a']); await api.pause(); await api.retry('a');
    await api.exportFiles(['a']); await api.quarantine(['a'], '移入隔离区'); await api.restore(['a']); await api.reveal('/registered/file');
    expect(calls).toEqual([
      ['get_snapshot', undefined], ['update_settings', { settings: snapshot.settings }], ['scan_source', undefined],
      ['start_analysis', { fileIds: null }], ['start_analysis', { fileIds: ['a'] }], ['pause_analysis', undefined],
      ['retry_file', { fileId: 'a' }], ['export_files', { fileIds: ['a'] }],
      ['quarantine_files', { fileIds: ['a'], confirmation: '移入隔离区' }], ['restore_files', { fileIds: ['a'] }],
      ['reveal_path', { path: '/registered/file' }],
    ]);
  });
  it('preserves real native command errors instead of injecting demo state', async () => {
    const request: Invoke = async () => { throw new Error('NAS volume disconnected'); };
    const api = createNativeBridge(request);
    await expect(api.getSnapshot()).rejects.toThrow('NAS volume disconnected');
    await expect(api.preview('/real/file.mp4')).rejects.toThrow('NAS volume disconnected');
    expect(api.mode).toBe('native');
  });
  it('receives native menu actions and recovers the latest action on startup', async () => {
    const event = { sequence: 2, page: 'settings' as const, notice: null, error: null };
    let listener: ((message: { event: string; id: number; payload: typeof event }) => void) | undefined;
    let stopped = false;
    const api = createNativeBridge(async <T>(command: string) => {
      expect(command).toBe('get_desktop_event'); return event as T;
    }, async (name, receive) => {
      expect(name).toBe('personcut:desktop'); listener = receive;
      return () => { stopped = true; };
    });
    expect(await api.getDesktopEvent!()).toEqual(event);
    const received: unknown[] = [];
    const stop = await api.onDesktopEvent!(payload => received.push(payload));
    listener!({ event: 'personcut:desktop', id: 1, payload: event });
    expect(received).toEqual([event]); stop(); expect(stopped).toBe(true);
  });
});
