import { Input } from './ui/input';
import { Button } from './ui/button';
import { useEffect, useRef, useState } from 'react';
import { Archive, ArchiveRestore, HardDrive, TriangleAlert, X } from 'lucide-react';
import type { FileJob } from '../types';
import { formatBytes } from '../format';

export function QuarantineDialog({ kind, files, busy, error, onClose, onConfirm }: {
  kind: 'quarantine' | 'restore'; files: FileJob[]; busy: boolean; error: string | null; onClose: () => void; onConfirm: (confirmation: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [confirmation, setConfirmation] = useState('');
  const requiresPhrase = kind === 'quarantine' && files.some(f => f.status === 'empty');
  const allowed = !requiresPhrase || confirmation === '移入隔离区';
  const totalBytes = files.reduce((sum, file) => sum + file.size, 0);
  useEffect(() => {
    const prior = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    return () => { dialog.current?.close(); prior?.focus({ preventScroll: true }); };
  }, []);
  return <dialog className="confirm-dialog" ref={dialog} aria-labelledby="confirm-title" aria-describedby="confirm-description" onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
    <div className="dialog-heading"><span className="dialog-icon">{kind === 'quarantine' ? <Archive size={23} /> : <ArchiveRestore size={23} />}</span><Button variant="ghost" size="icon" className="icon-button" aria-label="关闭确认窗口" disabled={busy} onClick={onClose}><X size={18} /></Button></div>
    <h2 id="confirm-title">{kind === 'quarantine' ? `将 ${files.length} 个原片移入隔离区？` : `恢复 ${files.length} 个原片？`}</h2>
    <p id="confirm-description">{kind === 'quarantine' ? '原片将移动到原目录下的 .personcut-quarantine 文件夹。不会永久删除，可随时恢复；已导出片段保持可用。' : '原片将回到原来的目录。若原位置已有同名文件，程序会停止并报告错误，不会覆盖。'}</p>
    <div className="space-message"><HardDrive size={17} /><span>{kind === 'quarantine' ? '隔离仍占用存储空间，不会释放磁盘空间。' : '恢复不会删除已导出片段。'}<strong>本次原片合计 {formatBytes(totalBytes)}</strong></span></div>
    <div className="dialog-files">{files.slice(0, 4).map(file => <div key={file.id} title={file.relativePath}>{file.name}</div>)}{files.length > 4 && <small>及另外 {files.length - 4} 个原片</small>}</div>
    {requiresPhrase && <div className="phrase-guard"><p><TriangleAlert size={16} />含未检出人的录像。检测可能漏检，请确认已查看原片。</p><label htmlFor="quarantine-phrase">输入 <strong>移入隔离区</strong> 以确认人工复核</label><Input id="quarantine-phrase" autoFocus autoComplete="off" value={confirmation} onChange={e => setConfirmation(e.target.value)} placeholder="移入隔离区" disabled={busy} aria-describedby="phrase-help" /><small id="phrase-help">需要完全一致的文字，不含空格。</small></div>}
    {error && <div className="review-error" role="alert"><TriangleAlert size={15} /><span>{error}</span></div>}
    <div className="dialog-actions"><Button variant="outline" size="default" disabled={busy} onClick={onClose}>取消</Button><Button variant="default" size="default" disabled={busy || !allowed || !files.length} onClick={() => onConfirm(confirmation)}>{busy ? '正在处理…' : kind === 'quarantine' ? '确认移入隔离区' : '确认恢复原片'}</Button></div>
  </dialog>;
}
