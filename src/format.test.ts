import { describe, expect, it } from 'vitest';
import { clamp, eligibleIds, filteredFiles, formatBytes, formatDuration, PAGE_SIZE, segmentPosition, validateSettings } from './format';
import { defaultSettings, demoFiles } from './demo';

it('rejects an unbounded or fractional analysis queue limit', () => {
  for (const value of [0, 3, 1.5, NaN]) {
    const settings = { ...defaultSettings, analysisWorkers: value };
    expect(validateSettings(settings)).toContain('同时分析');
  }
});

describe('display and interval boundaries', () => {
  it('formats binary units without calling quarantine reclaimed space', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(NaN)).toBe('0 B');
    expect(formatBytes(1024)).toBe('1 KB');
    expect(formatBytes(1.5 * 1024 ** 3)).toBe('1.5 GB');
    expect(formatBytes(1024 ** 4)).toBe('1.0 TB');
  });
  it('handles duration boundaries and unread metadata', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(Infinity)).toBe('—');
    expect(formatDuration(-1)).toBe('—');
    expect(formatDuration(0)).toBe('00:00');
    expect(formatDuration(59.99)).toBe('00:59');
    expect(formatDuration(60)).toBe('01:00');
    expect(formatDuration(3600)).toBe('1:00:00');
    expect(formatDuration(3661)).toBe('1:01:01');
  });
  it('clips intervals to the video and never returns an invalid width', () => {
    expect(segmentPosition({ start: -5, end: 20 }, 100)).toEqual({ left: 0, width: 20 });
    expect(segmentPosition({ start: 80, end: 120 }, 100)).toEqual({ left: 80, width: 20 });
    expect(segmentPosition({ start: 100, end: 120 }, 100)).toEqual({ left: 100, width: 0 });
    expect(segmentPosition({ start: 70, end: 40 }, 100)).toEqual({ left: 70, width: 0 });
    expect(segmentPosition({ start: 5, end: 20 }, 0)).toEqual({ left: 0, width: 0 });
    expect(segmentPosition({ start: 5, end: 20 }, null)).toEqual({ left: 0, width: 0 });
    expect(clamp(NaN, 0, 10)).toBe(0);
  });
});

describe('library eligibility and settings guard', () => {
  const files = demoFiles('/source', '/output', '2026-12-23T10:00:00Z');
  it('searches filename and relative path, scopes filters and bounds pages', () => {
    expect(filteredFiles(files, '小米摄像机/客厅', 'all').every(f => f.relativePath.includes('客厅'))).toBe(true);
    expect(filteredFiles(files, '20261223', 'empty').map(f => f.id)).toEqual(['demo-2']);
    expect(filteredFiles(files, '  impossible  ', 'all')).toEqual([]);
    expect(filteredFiles(files, '', 'all').slice(0, PAGE_SIZE)).toHaveLength(50);
  });
  it('filters selected bulk actions by state and verified outputs', () => {
    const ids = files.slice(0, 6).map(f => f.id);
    expect(eligibleIds(files, ids, 'analyze')).toEqual(['demo-3', 'demo-4']);
    expect(eligibleIds(files, ids, 'export')).toEqual(['demo-0', 'demo-1']);
    expect(eligibleIds(files, ids, 'quarantine')).toEqual(['demo-1', 'demo-2']);
    expect(eligibleIds(files, ids, 'restore')).toEqual(['demo-5']);
    const unverified = structuredClone(files[1]); unverified.outputs[0].verified = false;
    expect(eligibleIds([unverified], [unverified.id], 'quarantine')).toEqual([]);
    unverified.outputs = [];
    expect(eligibleIds([unverified], [unverified.id], 'quarantine')).toEqual([]);
    const incomplete = { ...files[2], processedAt: null };
    expect(eligibleIds([incomplete], [incomplete.id], 'quarantine')).toEqual([]);
  });
  it('only offers deletion after valid analysis and complete verified export', () => {
    const ids = files.slice(0, 6).map(f => f.id);
    expect(eligibleIds(files, ids, 'delete')).toEqual(['demo-1', 'demo-2', 'demo-5']);
    expect(eligibleIds(files, [], 'delete')).toEqual([]);
    for (const changed of [
      { ...files[1], outputs: [] },
      { ...files[1], outputs: files[1].outputs.map(o => ({ ...o, verified: false })) },
      { ...files[1], outputs: files[1].outputs.map(o => ({ ...o, sourceStart: o.start + 1 })) },
      { ...files[2], processedAt: null },
      { ...files[2], segments: files[1].segments },
      { ...files[1], status: 'trashed' as const },
      { ...files[1], status: 'deleted' as const },
      { ...files[1], status: 'removalpending' as const },
    ]) expect(eligibleIds([changed], [changed.id], 'delete')).toEqual([]);
  });
  it('exports all pending recordings without selection, including later pages', () => {
    const batch = structuredClone(files);
    for (const file of batch.slice(6)) { file.status = 'queued'; file.segments = []; }
    batch[66] = { ...batch[0], id: 'demo-66' };
    expect(eligibleIds(batch, [], 'export')).toEqual(['demo-0', 'demo-66']);
    batch[0].segments = [];
    expect(eligibleIds(batch, [], 'export')).toEqual(['demo-66']);
  });
  it('does not replace an ineligible selection with all pending exports', () => {
    expect(eligibleIds(files, ['demo-2'], 'export')).toEqual([]);
    expect(eligibleIds(files, ['missing-recording'], 'export')).toEqual([]);
    expect(eligibleIds(files, ['demo-1'], 'export')).toEqual(['demo-1']);
  });
  it('blocks partial and overlapping directories before IPC; allows first-run empty state', () => {
    expect(validateSettings(defaultSettings)).toBe(null);
    expect(validateSettings({ ...defaultSettings, sourceDir: '/source' })).toContain('同时选择');
    expect(validateSettings({ ...defaultSettings, sourceDir: ' ' })).toContain('空白');
    expect(validateSettings({ ...defaultSettings, sourceDir: '/NAS/Camera', outputDir: '/NAS/Camera/clips' })).toContain('不能相同');
    expect(validateSettings({ ...defaultSettings, sourceDir: '/NAS/Camera/', outputDir: '/NAS/Camera' })).toContain('不能相同');
    expect(validateSettings({ ...defaultSettings, sourceDir: '/NAS/Camera', outputDir: '/NAS/Camera2' })).toBe(null);
    expect(validateSettings({ ...defaultSettings, sourceDir: '/NAS/Camera', outputDir: '/NAS/Camera/../Clips' })).toBe(null);
    expect(validateSettings({ ...defaultSettings, sampleFps: NaN })).toContain('采样帧率');
    expect(validateSettings({ ...defaultSettings, stableSeconds: .5 })).toContain('整数秒');
    expect(validateSettings({ ...defaultSettings, watchIntervalSeconds: 4 })).toContain('5–3600');
    expect(validateSettings({ ...defaultSettings, watchEnabled: true })).toContain('配置');
  });
  it('rejects unknown export modes before native IPC', () => {
    const invalid = { ...defaultSettings, exportMode: 'unknown' as typeof defaultSettings.exportMode };
    expect(validateSettings(invalid)).toContain('导出模式');
  });
});
