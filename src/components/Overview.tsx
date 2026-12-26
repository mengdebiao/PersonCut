import { ArrowDownRight, Clock3, FileVideo, ScanLine } from 'lucide-react';
import type { Snapshot } from '../types';
import { fileProgress, formatBytes, formatDuration } from '../format';

export function Overview({ snapshot }: { snapshot: Snapshot }) {
  const analyzedDuration = snapshot.files.filter(f => f.processedAt).reduce((sum, f) => sum + (f.duration ?? 0), 0);
  const reduction = analyzedDuration > 0 ? Math.max(0, (1 - snapshot.stats.keepDuration / analyzedDuration) * 100) : null;
  const active = snapshot.files.find(f => f.status === 'analyzing' || f.status === 'exporting');
  const progress = snapshot.scanning ? Math.min(100, Math.max(0, snapshot.scanProgress * 100)) : active ? fileProgress(active) : 0;
  return <section className="overview" aria-label="录像统计">
    <div className="stat"><div className="stat-label"><FileVideo size={15} />录像文件</div><div className="stat-value">{snapshot.files.length}<span>个</span></div><small>原片合计 {formatBytes(snapshot.stats.totalBytes)}</small></div>
    <div className="stat"><div className="stat-label"><Clock3 size={15} />保留时长</div><div className="stat-value">{formatDuration(snapshot.stats.keepDuration)}</div><small>已分析 {snapshot.stats.analyzedFiles} 个文件</small></div>
    <div className="stat"><div className="stat-label"><ArrowDownRight size={15} />时长减少</div><div className="stat-value">{reduction === null ? '—' : `${reduction.toFixed(0)}%`}</div><small>按已分析录像估算 · 非释放空间</small></div>
    <div className={`stat processing-stat ${snapshot.running || snapshot.scanning ? 'is-running' : ''}`}>
      <div className="stat-label"><ScanLine size={15} />当前任务{snapshot.running && <span className="live-dot" />}</div>
      <div className="task-title" title={active?.name}>{snapshot.scanning ? '正在扫描目录' : active ? `${active.status === 'exporting' ? '导出' : '分析'} · ${active.name}` : '等待开始处理'}</div>
      <div className="progress-track"><span style={{ width: `${progress}%` }} /></div>
      <small>{snapshot.running || snapshot.scanning ? `${progress.toFixed(0)}% · ${snapshot.scanning ? '稳定文件扫描' : active?.status === 'exporting' ? '验证并导出片段' : '逐帧采样检测'}` : '分析与导出均在这台电脑完成'}</small>
    </div>
  </section>;
}
