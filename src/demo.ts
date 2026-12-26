import type { Bridge } from './bridge';
import type { FileJob, OutputClip, Settings, Snapshot } from './types';
import { eligibleIds, sourceAvailable, validateSettings } from './format';

export const defaultSettings: Settings = {
  sourceDir: '', outputDir: '', sampleFps: 2, confidence: .35, preRoll: 5, postRoll: 10,
  mergeGap: 3, stableSeconds: 120, watchEnabled: false, watchIntervalSeconds: 30, ffmpegPath: null, ffprobePath: null,
  exportMode: 'fast',
  analysisWorkers: 2,
};

function recordingTimeRange(stem: string, start: number, end: number): string | null {
  const match = /^(.+)_([0-9]{14})_([0-9]{14})$/.exec(stem);
  if (!match || !Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start) return null;
  const stamp = (date: Date) => [date.getUTCFullYear().toString().padStart(4, '0'),
    ...[date.getUTCMonth() + 1, date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds()]
      .map(value => value.toString().padStart(2, '0'))].join('');
  const parse = (value: string) => {
    const date = new Date(0);
    date.setUTCFullYear(Number(value.slice(0, 4)), Number(value.slice(4, 6)) - 1, Number(value.slice(6, 8)));
    date.setUTCHours(Number(value.slice(8, 10)), Number(value.slice(10, 12)), Number(value.slice(12, 14)), 0);
    return !value.startsWith('0000') && stamp(date) === value ? date.getTime() : NaN;
  };
  // UTC arithmetic preserves the camera's written wall-clock time across local DST changes.
  const origin = parse(match[2]);
  if (!Number.isFinite(origin) || !(parse(match[3]) > origin)) return null;
  const from = stamp(new Date(origin + Math.floor(start) * 1000));
  const to = stamp(new Date(origin + Math.ceil(end) * 1000));
  return from.length === 14 && to.length === 14 ? `${match[1]}_${from}_${to}` : null;
}

function demoClipPath(output: string, relativePath: string, index: number, count: number, start: number, end: number): string {
  const stem = relativePath.split('/').pop()!.replace(/\.[^./]+$/, '');
  return `${output}/${recordingTimeRange(stem, start, end) ?? `${stem}${count > 1 ? `-${index + 1}` : ''}`}.mp4`;
}

export function emptyDemoSnapshot(): Snapshot {
  return { settings: { ...defaultSettings }, files: [], activity: [], running: false, scanning: false,
    scanProgress: 0, lastScanAt: null,
    system: { platform: 'macOS（模拟）', architecture: 'arm64', ffmpegAvailable: true, ffprobeAvailable: true,
      detectorAvailable: true, ffmpegPath: '/opt/homebrew/bin/ffmpeg', ffprobePath: '/opt/homebrew/bin/ffprobe',
      detectorPath: '/模拟/PersonCut.app/personcut-detector', appDataDir: '/模拟/PersonCut' },
    stats: { totalBytes: 0, totalDuration: 0, keepDuration: 0, analyzedFiles: 0, exportedFiles: 0, exportedBytes: 0, quarantinedBytes: 0 },
  };
}

export function demoFiles(source: string, output: string, at: string): FileJob[] {
  const statuses: FileJob['status'][] = ['ready', 'exported', 'empty', 'failed', 'queued', 'quarantined'];
  return Array.from({ length: 67 }, (_, i) => {
    const status = i < 6 ? statuses[i] : i % 4 === 0 ? 'ready' : 'queued';
    const name = `${i % 3 === 0 ? '门口' : i % 3 === 1 ? '客厅' : '走廊'}_20261223_${String(81000 + i * 100).padStart(6, '0')}.mp4`;
    const relativePath = `小米摄像机/${i % 3 === 0 ? '门口' : i % 3 === 1 ? '客厅' : '走廊'}/${name}`;
    const done = ['ready', 'exported', 'empty', 'quarantined'].includes(status);
    const segments = done && status !== 'empty' ? [
      { start: 24, end: 61, maxConfidence: .92, observations: 52 },
      { start: 128, end: 154, maxConfidence: .86, observations: 22 },
      { start: 236, end: 258, maxConfidence: .89, observations: 19 },
    ] : [];
    const outputs = status === 'exported' || status === 'quarantined' ? segments.map((s, n) => ({
      path: demoClipPath(output, relativePath, n, segments.length, s.start, s.end),
      start: s.start, end: s.end, duration: s.end - s.start, size: (s.end - s.start) * 240000, verified: true,
    })) : [];
    return { id: `demo-${i}`, path: `${source}/${relativePath}`, relativePath, name, size: 87 * 1024 ** 2 + i * 600000,
      modifiedAt: at, status, duration: status === 'queued' ? null : 300, fps: status === 'queued' ? null : 25,
      width: status === 'queued' ? null : 1920, height: status === 'queued' ? null : 1080,
      segments, outputs, analyzedFrames: done ? 600 : 0, totalFrames: status === 'queued' ? 0 : 600,
      analysisSeconds: done ? 28.4 : 0, processedAt: done ? at : null,
      error: status === 'failed' ? '模拟错误：无法解码视频流，原片保持不变。请检查文件是否完整或已加密。' : null,
      fingerprint: `demo-fingerprint-${i}` };
  });
}

export function createDemoBridge(initial: Snapshot = emptyDemoSnapshot(), clock = () => new Date().toISOString()): Bridge {
  let state = structuredClone(initial);
  const exported = new Map<string, { fileId: string; clip: OutputClip }>(
    state.files.flatMap(file => file.outputs.map(clip => [clip.path, { fileId: file.id, clip }])),
  );
  let queue: string[] = [];
  let exporting = false;
  let sequence = state.activity.length;
  const log = (message: string, level: 'info' | 'success' | 'warning' | 'error' = 'info', fileId: string | null = null) => {
    state.activity.unshift({ id: `demo-activity-${++sequence}`, at: clock(), level, message: `【模拟】${message}`, fileId });
    state.activity = state.activity.slice(0, 200);
  };
  const snapshot = () => {
    state.stats = {
      totalBytes: state.files.reduce((n, f) => n + f.size, 0),
      totalDuration: state.files.reduce((n, f) => n + (f.duration ?? 0), 0),
      keepDuration: state.files.reduce((n, f) => n + f.segments.reduce((v, s) => v + s.end - s.start, 0), 0),
      analyzedFiles: state.files.filter(f => f.processedAt).length,
      exportedFiles: state.files.filter(f => f.outputs.length > 0).length,
      exportedBytes: state.files.reduce((n, f) => n + f.outputs.reduce((v, o) => v + o.size, 0), 0),
      quarantinedBytes: state.files.filter(f => f.status === 'quarantined').reduce((n, f) => n + f.size, 0),
    };
    return structuredClone(state);
  };
  const configured = () => {
    if (!state.settings.sourceDir || !state.settings.outputDir) throw new Error('请先选择并保存两个目录。');
  };
  const idle = () => { if (state.running || state.scanning) throw new Error('请先暂停当前处理任务。'); };
  const fillSlots = () => {
    for (const id of queue.slice(0, exporting ? 1 : state.settings.analysisWorkers)) {
      const file = state.files.find(f => f.id === id)!;
      if (file.status !== 'analyzing' && file.status !== 'exporting') {
        file.status = exporting ? 'exporting' : 'analyzing';
        file.analyzedFrames = 0; file.totalFrames = 600;
      }
    }
  };
  const startWorker = (ids: string[], exportMode: boolean) => {
    idle(); configured();
    queue = ids.filter(id => state.files.some(f => f.id === id && (exportMode ? ['ready', 'exported'].includes(f.status) : ['queued', 'failed'].includes(f.status))));
    if (!queue.length) throw new Error(exportMode ? '请选择已分析且含保留片段的录像。' : '没有可分析的待处理录像，请先扫描目录。');
    exporting = exportMode;
    state.running = true;
    fillSlots();
    log(exportMode ? `开始模拟导出 ${queue.length} 个文件` : `开始模拟分析 ${queue.length} 个文件`);
    return snapshot();
  };
  return {
    mode: 'demo',
    async getSnapshot() {
      if (state.running && queue.length) {
        for (const id of queue.slice(0, exporting ? 1 : state.settings.analysisWorkers)) {
          const file = state.files.find(f => f.id === id)!;
          file.analyzedFrames = Math.min(600, file.analyzedFrames + 150);
          if (file.analyzedFrames === 600) {
            file.duration = 300; file.fps = 25; file.width = 1920; file.height = 1080;
            file.processedAt = clock(); file.error = null;
            if (exporting) {
              file.outputs = file.segments.map((s, i) => {
                const base = demoClipPath(state.settings.outputDir, file.relativePath, i, file.segments.length, s.start, s.end);
                const saved = [...exported.values()].find(record => record.fileId === file.id
                  && record.clip.start === s.start && record.clip.end === s.end
                  && record.clip.verified && (record.clip.exportMode ?? 'fast') === state.settings.exportMode
                  && (record.clip.path === base || /^-[1-9][0-9]*\.mp4$/.test(record.clip.path.slice(base.length - 4))
                    && record.clip.path.startsWith(base.slice(0, -4))));
                if (saved) return { ...saved.clip };
                let path = base;
                for (let collision = 1; exported.has(path); collision++) path = `${base.slice(0, -4)}-${collision}.mp4`;
                const clip: OutputClip = { path, start: s.start, end: s.end, duration: s.end - s.start,
                  size: (s.end - s.start) * 240000, verified: true, exportMode: state.settings.exportMode,
                  sourceStart: s.start, sourceEnd: s.end };
                exported.set(path, { fileId: file.id, clip });
                return clip;
              });
              file.status = 'exported';
            } else {
              file.segments = [{ start: 45, end: 92, maxConfidence: .91, observations: 60 }];
              file.status = 'ready';
            }
            log(`${file.name} ${exporting ? '模拟导出完成' : '模拟分析完成'}`, 'success', file.id);
            queue.splice(queue.indexOf(id), 1);
          }
        }
        fillSlots();
        if (!queue.length) state.running = false;
      }
      return snapshot();
    },
    async updateSettings(settings) {
      idle();
      const error = validateSettings(settings); if (error) throw new Error(error);
      const rootsChanged = settings.sourceDir !== state.settings.sourceDir || settings.outputDir !== state.settings.outputDir;
      if (rootsChanged && state.files.some(f => f.status === 'quarantined')) throw new Error('更改目录前请先恢复隔离区中的原片。');
      if (rootsChanged) { state.files = []; exported.clear(); }
      const changed = ['sampleFps', 'confidence', 'preRoll', 'postRoll', 'mergeGap'].some(k => settings[k as keyof Settings] !== state.settings[k as keyof Settings]);
      if (changed) {
        state.files.forEach(f => { if (sourceAvailable(f)) {
          f.status = 'queued'; f.segments = []; f.outputs = []; f.analyzedFrames = 0; f.processedAt = null; f.error = null;
        } });
        log('检测参数已更改，现有非隔离文件需重新分析', 'warning');
      } else if (settings.exportMode !== state.settings.exportMode) {
        state.files.forEach(f => { if (sourceAvailable(f)) {
          f.outputs = []; if (f.status === 'exported' || (f.status === 'failed' && f.processedAt && f.analyzedFrames > 0 && f.segments.length)) {
            f.status = 'ready'; f.error = null;
          }
        } });
        log('导出模式已更改，分析结果和已有片段文件保留');
      }
      state.settings = { ...settings }; log('设置已保存'); return snapshot();
    },
    async scan() {
      idle(); configured();
      if (!state.files.length) {
        state.files = demoFiles(state.settings.sourceDir, state.settings.outputDir, clock());
        state.files.forEach(file => file.outputs.forEach(clip => exported.set(clip.path, { fileId: file.id, clip })));
      }
      state.lastScanAt = clock(); state.scanProgress = 1; log(`扫描完成，共 ${state.files.length} 个模拟录像`); return snapshot();
    },
    async start(ids) { return startWorker(ids ?? state.files.map(f => f.id), false); },
    async pause() {
      for (const file of state.files.filter(f => f.status === 'analyzing' || f.status === 'exporting')) {
        file.status = exporting ? 'ready' : 'queued'; file.analyzedFrames = exporting ? file.totalFrames : 0;
      }
      state.running = false; queue = []; log('已暂停，未完成的文件下次从头处理', 'warning'); return snapshot();
    },
    async retry(id) {
      idle(); const file = state.files.find(f => f.id === id);
      if (!file || !sourceAvailable(file)) throw new Error('原片不可用，请从隔离区或系统回收站恢复原片后重新扫描。');
      file.status = 'queued'; file.segments = []; file.outputs = []; file.processedAt = null; file.analyzedFrames = 0; file.error = null;
      log(`${file.name} 已加入重新分析队列`, 'info', id); return snapshot();
    },
    async exportFiles(ids) { return startWorker(ids, true); },
    async quarantine(ids, confirmation) {
      idle(); const files = state.files.filter(f => ids.includes(f.id));
      if (!files.length || files.length !== ids.length) throw new Error('请选择可隔离的录像。');
      if (files.some(f => f.status === 'empty') && confirmation !== '移入隔离区') throw new Error('请输入“移入隔离区”确认已人工复核。');
      if (files.some(f => !(f.status === 'empty' || (f.status === 'exported' && f.outputs.length > 0 && f.outputs.length === f.segments.length && f.outputs.every(o => o.verified)))))
        throw new Error('请先分析并验证导出结果，或人工复核未检出人的原片。');
      files.forEach(f => { f.status = 'quarantined'; }); log(`已将 ${files.length} 个原片模拟移入隔离区；仍占用存储空间`, 'warning'); return snapshot();
    },
    async restore(ids) {
      idle(); const files = state.files.filter(f => ids.includes(f.id) && f.status === 'quarantined');
      if (!files.length) throw new Error('请选择已隔离的录像。');
      files.forEach(f => { f.status = f.outputs.length ? 'exported' : 'empty'; }); log(`已模拟恢复 ${files.length} 个原片`, 'success'); return snapshot();
    },
    async removeFiles(targets, mode, confirmation, reviewedEmpty) {
      idle();
      if (!targets.length) throw new Error('请明确选择要删除的原片。');
      if (confirmation !== (mode === 'trash' ? '移入回收站' : '永久删除')) throw new Error('请再次确认删除方式；永久删除需输入完全一致的确认文字。');
      const removedIds: string[] = [], failures: { fileId: string; message: string }[] = [];
      const seen = new Set<string>();
      for (const target of targets) {
        if (seen.has(target.fileId)) continue;
        seen.add(target.fileId);
        const file = state.files.find(f => f.id === target.fileId);
        const error = !file ? '找不到原片。' : file.fingerprint !== target.fingerprint ? '原片记录已变化，请重新复核。' :
          !eligibleIds([file], [file.id], 'delete').length ? '原片不可删除，请先完成有效分析和全部保留片段的验证导出。' :
          !file.segments.length && !reviewedEmpty ? '未检出人的原片需先确认已人工复核。' : null;
        if (error) {
          failures.push({ fileId: target.fileId, message: error });
          if (file) file.error = error;
          log(`原片删除未完成：${file?.name ?? target.fileId}；${error}`, 'error', target.fileId);
        } else if (file) {
          file.status = mode === 'trash' ? 'trashed' : 'deleted'; file.error = null;
          removedIds.push(file.id);
          log(`${mode === 'trash' ? '原片已模拟移入系统回收站' : '原片已模拟永久删除'}：${file.name}；导出片段保留`, 'warning', file.id);
        }
      }
      return { snapshot: snapshot(), removedIds, failures };
    },
    async preview() { return null; },
    async reveal() { log('模拟模式无法打开 Finder；桌面应用可定位真实文件'); },
    async chooseDirectory(kind) { return kind === 'source' ? '/Volumes/fnOS/小米录像' : '/Volumes/fnOS/PersonCut片段'; },
  };
}
