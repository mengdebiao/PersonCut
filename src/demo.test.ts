import { describe, expect, it } from 'vitest';
import { createDemoBridge, defaultSettings, demoFiles, emptyDemoSnapshot } from './demo';

const settings = { ...defaultSettings, sourceDir: '/Volumes/NAS/camera', outputDir: '/Volumes/NAS/clips' };
async function configured() {
  const demo = createDemoBridge(); await demo.updateSettings(settings); await demo.scan(); return demo;
}

describe('explicit browser demo adapter state', () => {
  it('simulates original removal with explicit confirmation and retains registered clips', async () => {
    const demo = await configured();
    const before = await demo.getSnapshot();
    const targets = before.files.slice(1, 3).map(f => ({ fileId: f.id, fingerprint: f.fingerprint }));
    await expect(demo.removeFiles(targets, 'permanent', '永久删除 ', true)).rejects.toThrow('确认');
    const unreviewed = await demo.removeFiles(targets, 'trash', '移入回收站', false);
    expect(unreviewed.removedIds).toEqual(['demo-1']);
    expect(unreviewed.failures.map(f => f.fileId)).toEqual(['demo-2']);
    expect(unreviewed.snapshot.files[1].outputs).toEqual(before.files[1].outputs);
    expect(unreviewed.snapshot.files[1].status).toBe('trashed');
    const removed = await demo.removeFiles(targets.slice(1), 'permanent', '永久删除', true);
    expect(removed.snapshot.files[2].status).toBe('deleted');
    expect(removed.snapshot.activity.some(a => a.fileId === 'demo-2' && a.message.includes('永久删除'))).toBe(true);
    const settingsChanged = await demo.updateSettings({ ...settings, sampleFps: 3 });
    expect(settingsChanged.files[1].status).toBe('trashed');
    expect(settingsChanged.files[1].outputs).toEqual(before.files[1].outputs);
    expect(settingsChanged.files[2].status).toBe('deleted');
    await expect(demo.retry('demo-2')).rejects.toThrow('原片');
  });
  it('refuses stale confirmation targets and continues later eligible files', async () => {
    const demo = await configured(); const before = await demo.getSnapshot();
    const result = await demo.removeFiles([
      { fileId: 'demo-1', fingerprint: 'stale' },
      { fileId: 'demo-2', fingerprint: before.files[2].fingerprint },
      { fileId: 'demo-0', fingerprint: before.files[0].fingerprint },
    ], 'trash', '移入回收站', true);
    expect(result.removedIds).toEqual(['demo-2']);
    expect(result.failures.map(f => f.fileId)).toEqual(['demo-1', 'demo-0']);
    expect(result.snapshot.files[1].status).toBe('exported');
  });
  it('exports timestamped recordings using each clip interval and reuses new names', async () => {
    const initial = emptyDemoSnapshot();
    initial.settings = settings;
    initial.files = demoFiles(settings.sourceDir, settings.outputDir, '2026-12-25T00:00:00Z').slice(0, 1);
    const file = initial.files[0];
    file.name = '00_20261028114216_20261028115708.mp4';
    file.relativePath = `camera/${file.name}`;
    file.path = `${settings.sourceDir}/${file.relativePath}`;
    file.segments = [{ start: 60.0, end: 112.0, maxConfidence: .9, observations: 4 },
      { start: 180.2, end: 212.3, maxConfidence: .9, observations: 4 }];
    const demo = createDemoBridge(initial);
    await demo.exportFiles([file.id]);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    const expected = ['/Volumes/NAS/clips/00_20261028114316_20261028114408.mp4',
      '/Volumes/NAS/clips/00_20261028114516_20261028114549.mp4'];
    expect((await demo.getSnapshot()).files[0].outputs.map(o => o.path)).toEqual(expected);
    await demo.exportFiles([file.id]);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files[0].outputs.map(o => o.path)).toEqual(expected);
  });
  it('keeps old timestamped exports and names new clips across midnight', async () => {
    const initial = emptyDemoSnapshot();
    initial.settings = settings;
    initial.files = demoFiles(settings.sourceDir, settings.outputDir, '2026-12-25T00:00:00Z').slice(1, 2);
    const file = initial.files[0];
    file.name = '00_20261231235959_20270101001000.mp4';
    file.relativePath = `camera/${file.name}`;
    file.path = `${settings.sourceDir}/${file.relativePath}`;
    file.segments = [{ start: 1.0, end: 2.1, maxConfidence: .9, observations: 4 }];
    file.outputs = [{ path: `${settings.outputDir}/${file.name}`, start: 1.0, end: 2.1,
      size: 100, duration: 1.1, verified: true, exportMode: 'fast' }];
    const demo = createDemoBridge(initial);
    await demo.exportFiles([file.id]);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files[0].outputs[0].path)
      .toBe('/Volumes/NAS/clips/00_20270101000000_20270101000002.mp4');
  });
  it('advances two selected files together and pauses both', async () => {
    const demo = await configured();
    const started = await demo.start(['demo-3', 'demo-4', 'demo-9']);
    expect(started.files.filter(f => f.status === 'analyzing')).toHaveLength(2);
    const progress = await demo.getSnapshot();
    expect(progress.files[3].analyzedFrames).toBe(150);
    expect(progress.files[4].analyzedFrames).toBe(150);
    expect(progress.files[9].status).toBe('queued');
    const paused = await demo.pause();
    expect(paused.files.filter(f => f.status === 'analyzing')).toHaveLength(0);
    expect(paused.running).toBe(false);
  });
  it('keeps completed analysis when changing processing speed', async () => {
    const demo = await configured();
    const updated = await demo.updateSettings({ ...settings, analysisWorkers: 1 });
    expect(updated.settings.analysisWorkers).toBe(1);
    expect(updated.files[0].status).toBe('ready');
    expect(updated.files[0].segments).toHaveLength(3);
  });
  it('starts empty, rejects partial config and populates only after both directories and scan', async () => {
    const demo = createDemoBridge();
    expect(demo.mode).toBe('demo'); expect((await demo.getSnapshot()).files).toHaveLength(0);
    await expect(demo.updateSettings({ ...defaultSettings, sourceDir: '/source' })).rejects.toThrow('同时选择');
    expect((await demo.getSnapshot()).settings.sourceDir).toBe('');
    await demo.updateSettings(settings);
    expect((await demo.getSnapshot()).files).toHaveLength(0);
    expect((await demo.scan()).files).toHaveLength(67);
    expect(await demo.preview('/not-real.mp4')).toBe(null);
  });
  it('progresses selected jobs, pauses to queued, and exports verified clips', async () => {
    const demo = await configured();
    expect((await demo.start(['demo-4'])).running).toBe(true);
    expect((await demo.getSnapshot()).files[4].analyzedFrames).toBe(150);
    const paused = await demo.pause(); expect(paused.running).toBe(false); expect(paused.files[4].status).toBe('queued');
    await demo.exportFiles(['demo-0']);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    const snapshot = await demo.getSnapshot();
    expect(snapshot.files[0].status).toBe('exported');
    expect(snapshot.files[0].outputs).toHaveLength(3);
    expect(snapshot.files[0].outputs.every(o => o.verified)).toBe(true);
    expect(snapshot.files[0].outputs.map(o => o.path)).toEqual([
      '/Volumes/NAS/clips/门口_20261223_081000-1.mp4',
      '/Volumes/NAS/clips/门口_20261223_081000-2.mp4',
      '/Volumes/NAS/clips/门口_20261223_081000-3.mp4',
    ]);
    expect(snapshot.running).toBe(false);
  });
  it('exports a single segment under the original name without a recording folder', async () => {
    const initial = emptyDemoSnapshot();
    initial.settings = settings;
    initial.files = demoFiles(settings.sourceDir, settings.outputDir, '2026-12-25T00:00:00Z').slice(0, 1);
    initial.files[0].segments = initial.files[0].segments.slice(0, 1);
    const demo = createDemoBridge(initial);
    await demo.exportFiles(['demo-0']);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files[0].outputs[0].path).toBe('/Volumes/NAS/clips/门口_20261223_081000.mp4');
  });
  it('keeps export modes in distinct files and reuses verified paths when switching back', async () => {
    const demo = await configured();
    await demo.exportFiles(['demo-0']);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    const fastPaths = (await demo.getSnapshot()).files[0].outputs.map(o => o.path);
    await demo.updateSettings({ ...settings, exportMode: 'exact' });
    await demo.exportFiles(['demo-0']);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files[0].outputs.map(o => o.path)).toEqual([
      '/Volumes/NAS/clips/门口_20261223_081000-1-1.mp4',
      '/Volumes/NAS/clips/门口_20261223_081000-2-1.mp4',
      '/Volumes/NAS/clips/门口_20261223_081000-3-1.mp4',
    ]);
    await demo.updateSettings(settings);
    await demo.exportFiles(['demo-0']);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files[0].outputs.map(o => o.path)).toEqual(fastPaths);
  });
  it('does not adopt a different source with the same file name and segment', async () => {
    const initial = emptyDemoSnapshot();
    initial.settings = settings;
    initial.files = demoFiles(settings.sourceDir, settings.outputDir, '2026-12-25T00:00:00Z').slice(0, 2);
    initial.files.forEach(file => { file.status = 'ready'; file.outputs = []; file.segments = initial.files[0].segments.slice(0, 1); });
    initial.files[1].name = initial.files[0].name;
    initial.files[1].relativePath = `另一台摄像机/${initial.files[0].name}`;
    initial.files[1].path = `${settings.sourceDir}/${initial.files[1].relativePath}`;
    const demo = createDemoBridge(initial);
    await demo.exportFiles(['demo-0', 'demo-1']);
    for (let i = 0; i < 8; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files.map(file => file.outputs[0].path)).toEqual([
      '/Volumes/NAS/clips/门口_20261223_081000.mp4',
      '/Volumes/NAS/clips/门口_20261223_081000-1.mp4',
    ]);
  });
  it('requires exact phrase for any mixed empty result and supports restoration', async () => {
    const demo = await configured();
    await expect(demo.quarantine(['demo-1', 'demo-2'], '')).rejects.toThrow('人工复核');
    await expect(demo.quarantine(['demo-2'], '移入隔离区 ')).rejects.toThrow('人工复核');
    expect((await demo.getSnapshot()).files[2].status).toBe('empty');
    await demo.quarantine(['demo-1', 'demo-2'], '移入隔离区');
    const snapshot = await demo.getSnapshot();
    expect(snapshot.files[1].status).toBe('quarantined'); expect(snapshot.files[1].outputs).toHaveLength(3);
    expect(snapshot.stats.quarantinedBytes).toBeGreaterThan(snapshot.files[1].size);
    const restored = await demo.restore(['demo-1', 'demo-2']);
    expect(restored.files[1].status).toBe('exported'); expect(restored.files[2].status).toBe('empty');
    expect(restored.activity[0].message).toContain('模拟');
  });
  it('changes export mode without discarding analysis or quarantined outputs', async () => {
    const demo = await configured();
    const updated = await demo.updateSettings({ ...settings, exportMode: 'exact' });
    expect(updated.files[0].status).toBe('ready');
    expect(updated.files[0].segments).toHaveLength(3);
    expect(updated.files[1].status).toBe('ready');
    expect(updated.files[1].outputs).toHaveLength(0);
    expect(updated.files[5].status).toBe('quarantined');
    expect(updated.files[5].outputs).toHaveLength(3);
    await demo.exportFiles(['demo-0']);
    for (let i = 0; i < 4; i++) await demo.getSnapshot();
    expect((await demo.getSnapshot()).files[0].outputs[0].exportMode).toBe('exact');
  });
  it('invalidates detection results on settings change and protects quarantine across directory changes', async () => {
    const demo = await configured();
    await expect(demo.updateSettings({ ...settings, outputDir: '/another' })).rejects.toThrow('恢复隔离区');
    const updated = await demo.updateSettings({ ...settings, sampleFps: 3 });
    expect(updated.files[0].status).toBe('queued'); expect(updated.files[0].segments).toHaveLength(0);
    expect(updated.files[1].outputs).toHaveLength(0); expect(updated.files[5].status).toBe('quarantined');
    expect(updated.files[5].outputs).toHaveLength(3);
    await expect(demo.quarantine(['demo-0'], '')).rejects.toThrow('分析');
  });
});
