import { useEffect, useRef, useState } from 'react';
import { HardDrive, Trash2, TriangleAlert, X } from 'lucide-react';
import type { FileJob, RemovalMode } from '../types';
import { formatBytes } from '../format';
import { Button } from './ui/button';
import { Input } from './ui/input';
import { Checkbox } from './ui/checkbox';

export function DeleteDialog({ files, busy, error, onClose, onConfirm }: {
  files: FileJob[]; busy: boolean; error: string | null; onClose: () => void;
  onConfirm: (mode: RemovalMode, confirmation: string, reviewedEmpty: boolean) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<RemovalMode>('trash');
  const [phrase, setPhrase] = useState('');
  const [reviewed, setReviewed] = useState(false);
  const requiresReview = files.some(f => !f.segments.length);
  const allowed = files.length > 0 && (!requiresReview || reviewed) && (mode === 'trash' || phrase === '永久删除');
  useEffect(() => {
    const prior = document.activeElement as HTMLElement | null;
    const current = dialog.current;
    current?.showModal();
    return () => { current?.close(); prior?.focus({ preventScroll: true }); };
  }, []);
  const chooseMode = (next: RemovalMode) => { setMode(next); setPhrase(''); };
  return <dialog className="confirm-dialog delete-dialog" ref={dialog} aria-labelledby="delete-title" aria-describedby="delete-description" onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><span className="dialog-icon"><Trash2 size={23} /></span><Button variant="ghost" size="icon" className="icon-button" aria-label="关闭删除确认窗口" disabled={busy} onClick={onClose}><X size={18} /></Button></div>
    <h2 id="delete-title">删除 {files.length} 个原片？</h2>
    <p id="delete-description">请选择删除方式。只处理以下原片，已导出片段会保留。</p>
    <div className="space-message"><HardDrive size={17} /><span>本次原片合计 <strong>{formatBytes(files.reduce((sum, f) => sum + f.size, 0))}</strong></span></div>
    <div className="dialog-files">{files.slice(0, 4).map(file => <div key={file.id} title={file.relativePath}>{file.name}</div>)}{files.length > 4 && <small>及另外 {files.length - 4} 个原片</small>}</div>
    <fieldset className="delete-modes" disabled={busy}><legend>删除方式</legend>
      <label className={mode === 'trash' ? 'selected' : ''}><input type="radio" name="delete-mode" aria-label="移入系统回收站" checked={mode === 'trash'} onChange={() => chooseMode('trash')} /><span><strong>移入系统回收站 <small>默认</small></strong><span>清空前可取回，仍占用存储空间。macOS 中称为废纸篓。</span></span></label>
      <label className={mode === 'permanent' ? 'selected' : ''}><input type="radio" name="delete-mode" aria-label="永久删除原片" checked={mode === 'permanent'} onChange={() => chooseMode('permanent')} /><span><strong>永久删除原片</strong><span>跳过系统回收站，软件内无法恢复。</span></span></label>
    </fieldset>
    {mode === 'trash' && <p className="delete-help">NAS 或共享磁盘可能不支持系统回收站。失败时会报告结果，绝不会自动改为永久删除；你可以重新选择隔离或永久删除。</p>}
    {requiresReview && <div className="phrase-guard"><p><TriangleAlert size={16} />含未检出人的录像，检测仍可能漏检。</p><label className="delete-review" htmlFor="delete-review"><Checkbox id="delete-review" disabled={busy} checked={reviewed} onCheckedChange={value => setReviewed(value === true)} />我已人工查看并复核所有未检出人的原片</label></div>}
    {mode === 'permanent' && <div className="phrase-guard"><label htmlFor="delete-phrase">输入“永久删除”以确认</label><Input id="delete-phrase" value={phrase} onChange={e => setPhrase(e.target.value)} placeholder="永久删除" autoComplete="off" disabled={busy} aria-describedby="delete-phrase-help" /><small id="delete-phrase-help">需要完全一致的文字，不含空格。</small></div>}
    {error && <div className="review-error" role="alert"><TriangleAlert size={15} /><span>{error}</span></div>}
    <div className="dialog-actions"><Button variant="outline" size="default" autoFocus disabled={busy} onClick={onClose}>取消</Button><Button variant={mode === 'permanent' ? 'destructive' : 'default'} size="default" disabled={busy || !allowed} onClick={() => onConfirm(mode, mode === 'trash' ? '移入回收站' : phrase, reviewed)}>{busy ? '正在处理…' : mode === 'trash' ? '确认移入回收站' : '确认永久删除'}</Button></div>
  </dialog>;
}
