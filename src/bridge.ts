import { convertFileSrc, invoke, isTauri } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';
import { listen, type EventCallback, type UnlistenFn } from '@tauri-apps/api/event';
import { createDemoBridge } from './demo';
import type { RemovalMode, RemovalResult, RemovalTarget, Settings, Snapshot } from './types';

export interface DesktopEvent {
  sequence: number;
  page: 'library' | 'settings' | 'activity' | null;
  notice: string | null;
  error: string | null;
}

export interface Bridge {
  readonly mode: 'native' | 'demo';
  getSnapshot(): Promise<Snapshot>;
  updateSettings(settings: Settings): Promise<Snapshot>;
  scan(): Promise<Snapshot>;
  start(fileIds?: string[]): Promise<Snapshot>;
  pause(): Promise<Snapshot>;
  retry(fileId: string): Promise<Snapshot>;
  exportFiles(fileIds: string[]): Promise<Snapshot>;
  quarantine(fileIds: string[], confirmation: string): Promise<Snapshot>;
  restore(fileIds: string[]): Promise<Snapshot>;
  removeFiles(targets: RemovalTarget[], mode: RemovalMode, confirmation: string, reviewedEmpty: boolean): Promise<RemovalResult>;
  preview(path: string): Promise<string | null>;
  reveal(path: string): Promise<void>;
  chooseDirectory(kind: 'source' | 'output', current: string): Promise<string | null>;
  getDesktopEvent?(): Promise<DesktopEvent>;
  onDesktopEvent?(receive: (event: DesktopEvent) => void): Promise<UnlistenFn>;
}

export type Invoke = <T>(command: string, args?: Record<string, unknown>) => Promise<T>;

export type DesktopListen = (event: string, handler: EventCallback<DesktopEvent>) => Promise<UnlistenFn>;

export function createNativeBridge(request: Invoke = invoke, subscribe: DesktopListen = listen): Bridge {
  return {
    mode: 'native',
    getDesktopEvent: () => request('get_desktop_event'),
    onDesktopEvent: receive => subscribe('personcut:desktop', event => receive(event.payload)),
    getSnapshot: () => request('get_snapshot'),
    updateSettings: settings => request('update_settings', { settings }),
    scan: () => request('scan_source'),
    start: fileIds => request('start_analysis', { fileIds: fileIds ?? null }),
    pause: () => request('pause_analysis'),
    retry: fileId => request('retry_file', { fileId }),
    exportFiles: fileIds => request('export_files', { fileIds }),
    quarantine: (fileIds, confirmation) => request('quarantine_files', { fileIds, confirmation }),
    restore: fileIds => request('restore_files', { fileIds }),
    removeFiles: (targets, mode, confirmation, reviewedEmpty) => request('remove_files', { targets, mode, confirmation, reviewedEmpty }),
    preview: async path => convertFileSrc(await request<string>('preview_path', { path })),
    reveal: path => request('reveal_path', { path }),
    chooseDirectory: async (kind, current) => {
      const chosen = await open({ directory: true, multiple: false, canCreateDirectories: true,
        title: kind === 'source' ? '选择原片目录（已挂载的 NAS 或本地文件夹）' : '选择片段输出目录（与原片目录独立）',
        defaultPath: current || undefined });
      return typeof chosen === 'string' ? chosen : null;
    },
  };
}

// A broken native bridge must surface an error; it must never turn into demo data.
export function detectMode(): 'native' | 'demo' {
  return isTauri() || (typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window) ? 'native' : 'demo';
}

export const bridge: Bridge = detectMode() === 'native' ? createNativeBridge() : createDemoBridge();
