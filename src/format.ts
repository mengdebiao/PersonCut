import type { FileJob, JobStatus, Segment, Settings } from './types';

export const PAGE_SIZE = 50;
export const statusLabels: Record<JobStatus, string> = {
  queued: '待分析', analyzing: '分析中', ready: '待导出', empty: '未检出人',
  exporting: '导出中', exported: '已导出', failed: '处理失败', quarantined: '已隔离',
  trashed: '已移入回收站', deleted: '原片已永久删除', removalpending: '删除结果待核查',
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  const unit = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  return `${(bytes / 1024 ** unit).toFixed(unit < 2 ? 0 : 1)} ${units[unit]}`;
}

export function formatDuration(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return '—';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function formatDate(value: string | null): string {
  if (!value) return '尚未扫描';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value;
  return date.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
}

export function clamp(value: number, min: number, max: number): number {
  return Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : min;
}

export function segmentPosition(segment: Pick<Segment, 'start' | 'end'>, duration: number | null) {
  if (!duration || !Number.isFinite(duration) || duration <= 0) return { left: 0, width: 0 };
  const start = clamp(segment.start, 0, duration);
  const end = clamp(segment.end, start, duration);
  return { left: start / duration * 100, width: (end - start) / duration * 100 };
}

export function keptDuration(file: FileJob): number {
  return file.segments.reduce((sum, s) => sum + Math.max(0, s.end - s.start), 0);
}

export function fileProgress(file: FileJob): number {
  return file.totalFrames > 0 ? clamp(file.analyzedFrames / file.totalFrames * 100, 0, 100) : 0;
}

export function sourceAvailable(file: FileJob): boolean {
  return !['quarantined', 'trashed', 'deleted', 'removalpending'].includes(file.status);
}

export function eligibleIds(files: FileJob[], selected: string[], action: 'analyze' | 'export' | 'quarantine' | 'restore' | 'delete'): string[] {
  const ids = new Set(selected);
  const allPendingExports = action === 'export' && selected.length === 0;
  return files.filter(f => (allPendingExports ? f.status === 'ready' : ids.has(f.id)) && (
    action === 'analyze' ? f.status === 'queued' || f.status === 'failed' :
    action === 'export' ? (f.status === 'ready' || f.status === 'exported') && f.segments.length > 0 :
    action === 'restore' ? f.status === 'quarantined' :
    action === 'delete' ? !!f.processedAt && f.analyzedFrames > 0 && !!f.duration && Number.isFinite(f.duration) && f.duration > 0 &&
      (f.status === 'empty' && !f.segments.length && !f.outputs.length ||
       (f.status === 'exported' || f.status === 'quarantined') && (
        f.status === 'quarantined' && !f.segments.length && !f.outputs.length ||
        f.segments.length > 0 && f.outputs.length === f.segments.length && f.outputs.every((o, i) => {
          const s = f.segments[i], start = o.sourceStart ?? o.start, end = o.sourceEnd ?? o.end;
          return o.verified && [o.start, o.end, start, end, o.duration].every(Number.isFinite) &&
            o.start === s.start && o.end === s.end && start >= 0 && start <= s.start + .000001 &&
            end >= s.end - .000001 && end <= f.duration! + .000001 && end > start && o.duration > 0 &&
            (o.exportMode === 'fast' || start === o.start && end === o.end);
        })
       )) :
    !!f.processedAt && f.analyzedFrames > 0 && !!f.duration && Number.isFinite(f.duration) && f.duration > 0 &&
    (f.status === 'empty' || (f.status === 'exported' && f.outputs.length === f.segments.length && f.outputs.length > 0 && f.outputs.every(o => o.verified)))
  )).map(f => f.id);
}

export function filteredFiles(files: FileJob[], query: string, status: JobStatus | 'all'): FileJob[] {
  const search = query.trim().toLocaleLowerCase();
  return files.filter(f => (status === 'all' || f.status === status) &&
    (!search || `${f.name}\n${f.relativePath}`.toLocaleLowerCase().includes(search)));
}

function normalizedPath(path: string): string {
  const parts: string[] = [];
  for (const part of path.trim().split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}

export function validateSettings(settings: Settings): string | null {
  if (!Number.isInteger(settings.analysisWorkers) || settings.analysisWorkers < 1 || settings.analysisWorkers > 2) return '同时分析的录像数量应为 1 或 2。';
  if (settings.exportMode !== 'fast' && settings.exportMode !== 'exact') return '导出模式应为快速复制或精确／兼容转码。';
  const { sourceDir, outputDir } = settings;
  if ((sourceDir !== '' && !sourceDir.trim()) || (outputDir !== '' && !outputDir.trim())) return '目录路径不能为空白，请重新选择文件夹。';
  if (!!sourceDir.trim() !== !!outputDir.trim()) return '请同时选择原片目录和片段输出目录，再保存配置。';
  if (sourceDir.trim()) {
    if (!sourceDir.startsWith('/') || !outputDir.startsWith('/')) return '请选择完整的本地或已挂载 NAS 目录路径。';
    const source = normalizedPath(sourceDir).toLocaleLowerCase();
    const output = normalizedPath(outputDir).toLocaleLowerCase();
    if (source === '/' || output === '/' || source === output || source.startsWith(`${output}/`) || output.startsWith(`${source}/`))
      return '原片与输出目录必须独立，不能相同或互相包含。建议选择两个同级文件夹。';
  }
  const checks: [number, number, number, string][] = [
    [settings.sampleFps, .1, 30, '采样帧率应为 0.1–30 fps'],
    [settings.confidence, 0, 1, '置信度应为 0–1'],
    [settings.preRoll, 0, 600, '前置保留应为 0–600 秒'],
    [settings.postRoll, 0, 600, '后置保留应为 0–600 秒'],
    [settings.mergeGap, 0, 600, '合并间隔应为 0–600 秒'],
    [settings.stableSeconds, 0, 86400, '稳定等待应为 0–86400 秒'],
    [settings.watchIntervalSeconds, 5, 3600, '自动扫描间隔应为 5–3600 秒'],
  ];
  for (const [value, min, max, message] of checks)
    if (!Number.isFinite(value) || value < min || value > max) return message;
  if (!Number.isInteger(settings.stableSeconds) || !Number.isInteger(settings.watchIntervalSeconds)) return '稳定等待和自动扫描间隔需填写整数秒。';
  if (settings.watchEnabled && !sourceDir.trim()) return '开启自动扫描前，请先配置原片与输出目录。';
  return null;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : typeof error === 'string' ? error : '操作未完成，请检查目录挂载和活动记录后重试。';
}
