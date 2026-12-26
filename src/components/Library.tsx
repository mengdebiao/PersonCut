import { Input } from './ui/input';
import { Button } from './ui/button';
import { useEffect, useMemo, useState } from 'react';
import { Archive, ArchiveRestore, ChevronLeft, ChevronRight, FileVideo, FolderSearch, Search, Trash2, X } from 'lucide-react';
import type { FileJob, JobStatus } from '../types';
import { eligibleIds, fileProgress, filteredFiles, formatBytes, formatDuration, PAGE_SIZE, statusLabels } from '../format';
import { StatusPill } from './StatusPill';
import { Checkbox } from './ui/checkbox';
import { SelectField } from './ui/select-field';

function PageCheckbox({ checked, partial, onChange }: { checked: boolean; partial: boolean; onChange: (checked: boolean) => void }) {
  return <Checkbox aria-label="选择本页录像" checked={partial ? 'indeterminate' : checked} onCheckedChange={value => onChange(value === true)} />;
}

export function Library({ files, selected, reviewId, disabled, configured, demo, onSelect, onSelectPage, onClear, onReview, onQuarantine, onRestore, onDelete, onScan }: {
  files: FileJob[]; selected: string[]; reviewId: string | null; disabled: boolean; configured: boolean; demo: boolean;
  onSelect: (id: string, checked: boolean) => void; onSelectPage: (ids: string[], checked: boolean) => void;
  onClear: () => void; onReview: (id: string) => void;
  onQuarantine: (ids: string[]) => void; onRestore: (ids: string[]) => void; onDelete: (ids: string[]) => void; onScan: () => void;
}) {
  const [query, setQuery] = useState('');
  const [status, setStatus] = useState<JobStatus | 'all'>('all');
  const [page, setPage] = useState(1);
  const filtered = useMemo(() => filteredFiles(files, query, status), [files, query, status]);
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const currentPage = Math.min(page, pages);
  const visible = filtered.slice((currentPage - 1) * PAGE_SIZE, currentPage * PAGE_SIZE);
  const selectedSet = useMemo(() => new Set(selected), [selected]);
  const pageSelected = visible.filter(f => selectedSet.has(f.id)).length;
  const quarantineIds = eligibleIds(files, selected, 'quarantine');
  const restoreIds = eligibleIds(files, selected, 'restore');
  const deleteIds = eligibleIds(files, selected, 'delete');
  useEffect(() => { if (page > pages) setPage(pages); }, [page, pages]);

  return <section className="library panel" aria-label="录像列表" aria-describedby="library-description">
    <p id="library-description" className="sr-only">查看检测结果，复核后再处理原片。每页最多显示 50 个录像。</p>
    <div className="panel-heading"><h2>录像库 <span>{files.length}</span></h2>
    <div className="library-filters"><div className="search-field"><Search size={16} /><Input aria-label="搜索录像" placeholder="搜索文件名或路径" value={query} onChange={e => { setQuery(e.target.value); setPage(1); }} />{query && <Button variant="ghost" size="icon" className="icon-button" aria-label="清空搜索" onClick={() => { setQuery(''); setPage(1); }}><X size={14} /></Button>}</div>
      <SelectField label="筛选状态" className="status-filter" value={status} onValueChange={value => { setStatus(value as JobStatus | 'all'); setPage(1); }} options={[{ value: 'all', label: '全部状态' }, ...Object.entries(statusLabels).map(([value, label]) => ({ value, label: `${label} · ${files.filter(f => f.status === value).length}` }))]} />
    </div></div>
    {files.length > 0 && <div className="bulk-bar"><span>{selected.length > 0 ? <>已选 <strong>{selected.length}</strong> 个 <button className="text-button" onClick={onClear}>清空</button></> : '勾选录像可指定导出范围'}</span><div className="bulk-buttons">
      <button disabled={disabled || !quarantineIds.length} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onQuarantine(quarantineIds); }} title={`仅处理 ${quarantineIds.length} 个符合条件的已选录像`}><Archive size={14} />隔离 {quarantineIds.length || ''}</button>
      <button disabled={disabled || !restoreIds.length} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onRestore(restoreIds); }}><ArchiveRestore size={14} />恢复 {restoreIds.length || ''}</button>
      <button disabled={disabled || !deleteIds.length} onClick={event => { event.currentTarget.focus({ preventScroll: true }); onDelete(deleteIds); }} title={`仅处理 ${deleteIds.length} 个完成有效分析且符合删除条件的已选原片；点击后选择回收站或永久删除`}><Trash2 size={14} />删除原片 {deleteIds.length}</button>
    </div></div>}
    {!files.length ? <div className="empty-state library-empty"><span className="empty-icon"><FolderSearch size={29} strokeWidth={1.5} /></span><h3>{configured ? '目录已就绪，开始扫描录像' : '把录像目录加入工作空间'}</h3><p>{configured ? '只收录已经稳定写入的文件。扫描不会改动原片。' : '选择已挂载的 NAS 原片目录和独立输出目录，配置保存后即可开始。'}</p><Button variant="default" size="default" disabled={disabled || !configured} onClick={onScan}><FolderSearch size={16} />{demo ? '扫描模拟目录' : '扫描目录'}</Button><small>原片保留 · 不上传云端 · 不自动隔离</small></div> :
      <div className="table-scroll"><table><thead><tr><th className="check-column"><PageCheckbox checked={visible.length > 0 && pageSelected === visible.length} partial={pageSelected > 0 && pageSelected < visible.length} onChange={checked => onSelectPage(visible.map(f => f.id), checked)} /></th><th>录像文件</th><th className="duration-column">时长 / 大小</th><th>处理状态</th></tr></thead><tbody>
        {visible.map(file => <tr key={file.id} className={reviewId === file.id ? 'reviewed-row' : ''} data-testid="file-row"><td><Checkbox aria-label={`选择 ${file.name}`} checked={selectedSet.has(file.id)} onCheckedChange={value => onSelect(file.id, value === true)} /></td>
          <td><button className="file-button" onClick={() => onReview(file.id)} aria-label={`复核 ${file.name}`} aria-pressed={reviewId === file.id}><span className="file-icon"><FileVideo size={18} strokeWidth={1.6} /></span><span className="file-text"><strong title={file.name}>{file.name}</strong>{file.relativePath !== file.name && <small title={file.relativePath}>{file.relativePath}</small>}</span></button></td>
          <td className="duration-column"><span className="numeric">{formatDuration(file.duration)}</span><small>{formatBytes(file.size)}</small></td>
          <td><StatusPill status={file.status} />{file.status === 'analyzing' && <div className="row-progress" aria-label={`分析进度 ${fileProgress(file).toFixed(0)}%`}><span style={{ width: `${fileProgress(file)}%` }} /></div>}{file.status === 'failed' && <small className="file-error" title={file.error ?? ''}>请查看错误详情</small>}</td>
        </tr>)}
      </tbody></table>{!visible.length && <div className="empty-state filter-empty"><Search size={26} /><h3>没有匹配的录像</h3><p>换一个关键词，或选择其他处理状态。</p><Button variant="outline" size="sm" onClick={() => { setQuery(''); setStatus('all'); setPage(1); }}>重置筛选</Button></div>}</div>}
    {files.length > 0 && <div className="pagination"><span>筛选结果 {filtered.length} 个 · 已选 {selected.length} 个</span><div><Button variant="ghost" size="icon" className="icon-button" aria-label="上一页" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}><ChevronLeft size={16} /></Button><span>第 {currentPage} / {pages} 页</span><Button variant="ghost" size="icon" className="icon-button" aria-label="下一页" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}><ChevronRight size={16} /></Button></div><span className="page-scope">全选仅限本页</span></div>}
  </section>;
}
