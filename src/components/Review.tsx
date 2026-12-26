import { Button } from './ui/button';
import { useRef, useState } from 'react';
import { Archive, ArchiveRestore, ArrowUpRight, Check, Download, FileVideo, Film, Play, RotateCcw, ScanLine, Trash2, TriangleAlert } from 'lucide-react';
import type { Bridge } from '../bridge';
import type { FileJob, Settings } from '../types';
import { clamp, eligibleIds, formatBytes, formatDuration, keptDuration, segmentPosition, sourceAvailable as hasSource } from '../format';
import { usePreview } from '../hooks/usePreview';
import { StatusPill } from './StatusPill';

export function Review({ file, settings, api, disabled, onReveal, onRetry, onExport, onQuarantine, onRestore, onDelete }: {
  file: FileJob | null; settings: Settings; api: Bridge; disabled: boolean;
  onReveal: (path: string) => void; onRetry: (id: string) => void;
  onExport: (ids: string[]) => void; onQuarantine: (ids: string[]) => void; onRestore: (ids: string[]) => void; onDelete: (ids: string[]) => void;
}) {
  const [clipPath, setClipPath] = useState<string | null>(file && !hasSource(file) ? file.outputs[0]?.path ?? null : null);
  const [time, setTime] = useState(0);
  const [decodeError, setDecodeError] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const pendingSeek = useRef<number | null>(null);
  const sourceAvailable = !!file && hasSource(file);
  const clip = file?.outputs.find(o => o.path === clipPath) ?? (!sourceAvailable ? file?.outputs[0] : undefined);
  const path = file ? clip?.path ?? (sourceAvailable ? file.path : null) : null;
  const preview = usePreview(api, path);

  const seek = (value: number) => {
    const next = clamp(value, 0, file?.duration ?? 0);
    setClipPath(null); setDecodeError(false); setTime(next); pendingSeek.current = next;
    if (!clip && player.current?.readyState && sourceAvailable) {
      player.current.currentTime = next; pendingSeek.current = null;
    }
  };
  const chooseClip = (path: string) => { setClipPath(path); setTime(0); setDecodeError(false); pendingSeek.current = null; };

  if (!file) return <aside className="review panel empty-review" aria-label="录像复核"><span className="empty-icon"><ScanLine size={28} strokeWidth={1.5} /></span><h3>在这里复核检测结果</h3><p>选择一个录像，查看原片、保留区间和导出片段。</p><span className="review-empty-detail">先检测 · 再复核 · 最后整理</span></aside>;
  const canExport = eligibleIds([file], [file.id], 'export').length > 0;
  const canQuarantine = eligibleIds([file], [file.id], 'quarantine').length > 0;
  const canDelete = eligibleIds([file], [file.id], 'delete').length > 0;
  const sourceMessage = file.status === 'trashed' ? '原片已移入系统回收站' : file.status === 'deleted' ? '原片已永久删除' : file.status === 'removalpending' ? '原片删除结果待核查' : '原片已隔离';
  const recoveryMessage = file.status === 'trashed' ? '请从系统回收站取回原片，再扫描目录。' : file.status === 'deleted' ? '原片无法在软件内恢复；已导出片段仍可预览。' : file.status === 'removalpending' ? '请检查原片目录与系统回收站，取回原片后重新扫描。' : '恢复原片后可重新预览与复核。';

  return <aside className="review panel" aria-label="录像复核">
    <div className="panel-heading"><div><h2>录像复核</h2><p className="review-filename" title={file.name}>{file.name}</p></div><Button variant="ghost" size="icon" className="icon-button" aria-label="在 Finder 中显示原片" title={sourceAvailable ? '在 Finder 中显示原片' : '恢复后可显示原片'} disabled={!sourceAvailable} onClick={() => onReveal(file.path)}><ArrowUpRight size={17} /></Button></div>
    <div className="preview-tabs"><button className={!clip ? 'active' : ''} aria-pressed={!clip} disabled={!sourceAvailable} onClick={() => { setClipPath(null); setTime(0); setDecodeError(false); }}><FileVideo size={13} />原片</button><span>{clip ? '导出片段' : sourceAvailable ? file.width ? `${file.width} × ${file.height}` : '尚未读取视频信息' : sourceMessage}</span><StatusPill status={file.status} /></div>
    <div className="video-frame">
      {api.mode === 'demo' && path ? <div className="demo-preview" data-testid="demo-preview"><div className="camera-corner top-left" /><div className="camera-corner bottom-right" /><div className="demo-room"><span className="demo-window" /><span className="demo-door" /><span className="demo-floor" />{file.segments.length > 0 && <span className="detection-box"><span>PERSON · 0.92</span><span className="person-figure" /></span>}</div><span className="demo-preview-label">模拟预览 · 无真实视频</span><span className="demo-time">{formatDuration(time)} / {formatDuration(clip?.duration ?? file.duration)}</span></div> :
      !path ? <div className="video-empty"><Archive size={28} /><p>{sourceMessage}</p><small>下方保留区间和已导出片段记录仍可查看。</small></div> :
      preview.loading ? <div className="video-empty"><span className="spinner" /><p>正在读取本地视频…</p></div> :
      preview.error || decodeError ? <div className="video-empty preview-error"><TriangleAlert size={25} /><p>{preview.error ?? '当前播放器无法解码这个视频格式。可在 Finder 中打开原片，或预览已导出的 H.264 片段。'}</p><Button variant="outline" size="sm" onClick={() => { setDecodeError(false); preview.retry(); }}>重试预览</Button></div> : preview.url && <video key={preview.url} ref={player} controls preload="metadata" src={preview.url} aria-label={clip ? '导出片段播放器' : '原片播放器'} onError={() => setDecodeError(true)} onTimeUpdate={e => setTime(e.currentTarget.currentTime)} onLoadedMetadata={e => { if (pendingSeek.current !== null) { e.currentTarget.currentTime = pendingSeek.current; pendingSeek.current = null; } }} />}
    </div>
    {clip && <div className="clip-preview-note"><Film size={13} /><span>正在预览片段 · 原片 {formatDuration(clip.sourceStart ?? clip.start)}–{formatDuration(clip.sourceEnd ?? clip.end)}</span><button className="text-button" onClick={() => onReveal(clip.path)}>定位文件<ArrowUpRight size={12} /></button></div>}
    <div className="review-body">
      <div className="timeline-heading"><h3>保留区间 <span>{file.segments.length}</span></h3><span>{formatDuration(keptDuration(file))} / {formatDuration(file.duration)}</span></div>
      <div className={`timeline ${!sourceAvailable ? 'unavailable' : ''}`}>
        <div className="timeline-segments">{file.segments.map((segment, i) => {
          const { left, width } = segmentPosition(segment, file.duration);
          return <button key={`${segment.start}-${segment.end}`} style={{ left: `${left}%`, width: `${width}%` }} disabled={!sourceAvailable} title={`区间 ${i + 1}：${formatDuration(segment.start)}–${formatDuration(segment.end)}`} aria-label={`跳转区间 ${i + 1}：${formatDuration(segment.start)} 至 ${formatDuration(segment.end)}`} onClick={() => seek(segment.start)} />;
        })}<span className="playhead" style={{ left: `${file.duration && !clip ? clamp(time / file.duration * 100, 0, 100) : 0}%` }} /></div>
        <input type="range" aria-label="原片时间轴" min="0" max={file.duration ?? 0} step="0.1" value={clip ? 0 : clamp(time, 0, file.duration ?? 0)} disabled={!sourceAvailable || !file.duration} onChange={e => seek(Number(e.target.value))} />
        <div className="timeline-times"><span>00:00</span><span>{!clip && time > 0 ? `当前 ${formatDuration(time)}` : '绿色为保留区间'}</span><span>{formatDuration(file.duration)}</span></div>
      </div>
      {file.segments.length > 0 ? <div className="segment-list">{file.segments.map((segment, i) => <button key={`${segment.start}-${segment.end}`} className="segment-row" disabled={!sourceAvailable} onClick={() => seek(segment.start)} aria-label={`播放保留区间 ${i + 1}`}><span className="segment-number">{String(i + 1).padStart(2, '0')}</span><span>{formatDuration(segment.start)} <span className="segment-dash">—</span> {formatDuration(segment.end)}</span><span className="segment-duration">{formatDuration(segment.end - segment.start)}</span><Play size={13} /></button>)}</div> : <div className="no-segments"><ScanLine size={18} /><span>{file.status === 'empty' ? '未检出人，仍需人工查看原片。' : !sourceAvailable ? '此录像没有保留区间。' : '分析完成后，保留区间会显示在这里。'}</span></div>}
      <div className="sampling-note"><TriangleAlert size={14} /><span>每秒采样 {settings.sampleFps} 帧，可能漏检静止、遮挡或短暂出现的人。未检出不代表无人，请人工复核原片。</span></div>
      {file.error && <div className="review-error" role="status"><TriangleAlert size={15} /><span>{file.error}</span></div>}
      <div className="exported-section"><div className="section-line"><h3>已导出片段 <span>{file.outputs.length}</span></h3>{file.outputs.length > 0 && <span className="verified-note"><Check size={12} />{file.outputs.every(o => o.verified) ? '全部已验证' : '存在未验证片段'}</span>}</div>
        {file.outputs.length > 0 ? <div className="clip-list">{file.outputs.map((output, i) => <div className={`clip-row ${clip?.path === output.path ? 'active' : ''}`} key={output.path}><button onClick={() => chooseClip(output.path)} aria-label={`预览导出片段 ${i + 1}`} aria-pressed={clip?.path === output.path} title={output.path}><Film size={15} /><span>片段 {String(i + 1).padStart(2, '0')}<small>{formatDuration(output.duration)} · {formatBytes(output.size)} · {output.verified ? '已验证' : '未验证'}</small></span><Play size={12} /></button><Button variant="ghost" size="icon" className="icon-button" aria-label={`在 Finder 中显示片段 ${i + 1}`} onClick={() => onReveal(output.path)}><ArrowUpRight size={15} /></Button></div>)}</div> : <p className="no-outputs">{file.status === 'empty' ? '未检出人，暂不生成片段。' : '导出后可在这里预览和定位片段。'}</p>}
      </div>
      <div className="review-metadata"><span>采样帧 <b>{file.analyzedFrames} / {file.totalFrames || '—'}</b></span><span>分析耗时 <b>{formatDuration(file.analysisSeconds)}</b></span></div>
    </div>
    <div className="review-actions">
      {canExport && <Button variant="secondary" size="default" disabled={disabled} onClick={() => onExport([file.id])}><Download size={15} />{file.status === 'exported' ? '再次导出当前录像' : '导出当前录像'}</Button>}
      {sourceAvailable && <Button variant="outline" size="default" disabled={disabled} onClick={() => onRetry(file.id)}><RotateCcw size={14} />{file.status === 'failed' ? '重试分析' : '重新分析'}</Button>}
      {canQuarantine && <Button variant="outline" size="default" className="quarantine-button" disabled={disabled} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onQuarantine([file.id]); }}><Archive size={14} />移入隔离区</Button>}
      {file.status === 'quarantined' && <Button variant="secondary" size="default" disabled={disabled} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onRestore([file.id]); }}><ArchiveRestore size={15} />恢复原片</Button>}
      {(sourceAvailable || file.status === 'quarantined') && <Button variant="outline" size="default" className="delete-button" disabled={disabled || !canDelete} title={canDelete ? '选择移入系统回收站或永久删除，需要二次确认' : '需完成有效分析；有保留片段时需全部验证导出'} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onDelete([file.id]); }}><Trash2 size={14} />删除原片</Button>}
      {file.status === 'quarantined' && <small className="quarantine-space-note">隔离只移动原片，仍占用 {formatBytes(file.size)} 存储空间。</small>}
      {['trashed', 'deleted', 'removalpending'].includes(file.status) && <small className="source-removal-note">{recoveryMessage}</small>}
    </div>
  </aside>;
}
