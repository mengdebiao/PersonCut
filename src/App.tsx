import { Button } from './components/ui/button';
import { useState } from 'react';
import { Archive, Check, CircleHelp, Download, FolderSearch, Monitor, Pause, Play, RefreshCw, TriangleAlert, X } from 'lucide-react';
import { bridge, type Bridge } from './bridge';
import { ActivityPage } from './components/ActivityPage';
import { DirectoryCards } from './components/DirectoryCards';
import { DeleteDialog } from './components/DeleteDialog';
import { Library } from './components/Library';
import { Overview } from './components/Overview';
import { QuarantineDialog } from './components/QuarantineDialog';
import { Review } from './components/Review';
import { SettingsPage } from './components/SettingsPage';
import { Sidebar, type Page } from './components/Sidebar';
import { MissingTools, SystemChecks } from './components/SystemChecks';
import { ThemeMenu } from './components/ThemeMenu';
import { eligibleIds, formatBytes, formatDate } from './format';
import { useWorkspace } from './hooks/useWorkspace';
import { useDesktopMenu } from './hooks/useDesktopMenu';
import { useUsageTour } from './hooks/useUsageTour';
import type { FileJob, RemovalMode, RemovalResult } from './types';

const pageCopy = {
  library: { title: '留下美好时光', subtitle: '从长时间录像中，整理值得保留的片段。' },
  settings: { title: '处理设置', subtitle: '调整分析、保留与导出规则，适应你的录像环境。' },
  activity: { title: '活动记录', subtitle: '查看处理进度、操作结果与需要处理的问题。' },
};

export default function App({ api = bridge }: { api?: Bridge }) {
  const [page, setPage] = useState<Page>('library');
  const [dialog, setDialog] = useState<{ kind: 'quarantine' | 'restore'; ids: string[] } | null>(null);
  const [deletionFiles, setDeletionFiles] = useState<FileJob[] | null>(null);
  const w = useWorkspace(api);
  useDesktopMenu(api, setPage, w.setNotice, w.setError);
  const { snapshot, draft } = w;
  const scanning = !!snapshot?.scanning || w.busy === '扫描目录';
  const active = !!snapshot?.running || scanning;
  const disabled = !!w.busy || active || !w.connected;
  const configured = !!snapshot?.settings.sourceDir && !!snapshot?.settings.outputDir;
  const systemReady = !!snapshot?.system.ffmpegAvailable && !!snapshot?.system.ffprobeAvailable && !!snapshot?.system.detectorAvailable;
  const files = snapshot?.files ?? [];
  const analyzeIds = eligibleIds(files, w.selected, 'analyze');
  const queuedIds = files.filter(f => f.status === 'queued' || f.status === 'failed').map(f => f.id);
  const exportIds = eligibleIds(files, w.selected, 'export');
  const tour = useUsageTour({ ...w, analyzeCount: w.selected.length ? analyzeIds.length : queuedIds.length, exportCount: exportIds.length }, page, setPage);
  const exportDescription = w.selected.length
    ? `已选 ${w.selected.length} 个录像，其中 ${exportIds.length} 个有保留片段可导出。`
    : exportIds.length
      ? '导出全部待导出录像，包含其他页；只导出部分时请勾选。'
      : files.some(file => file.status === 'exported')
        ? '暂无待导出录像；勾选已导出的录像可再次导出。'
        : '分析完成后，可在这里批量导出保留片段。';
  const queued = queuedIds.length;
  const dialogFiles = dialog ? files.filter(f => dialog.ids.includes(f.id)) : [];
  const onExport = (ids: string[]) => { void tour.track('export', () => w.run('导出片段', () => api.exportFiles(ids)), ids); };
  const onQuarantine = (ids: string[]) => setDialog({ kind: 'quarantine', ids });
  const onRestore = (ids: string[]) => setDialog({ kind: 'restore', ids });
  const onDelete = (ids: string[]) => { w.setError(null); setDeletionFiles(files.filter(f => ids.includes(f.id))); };
  const onConfirmDelete = async (mode: RemovalMode, confirmation: string, reviewedEmpty: boolean) => {
    if (!deletionFiles) return;
    let result: RemovalResult | undefined;
    const ok = await w.run(mode === 'trash' ? '移入系统回收站' : '永久删除原片', async () => {
      result = await api.removeFiles(deletionFiles.map(f => ({ fileId: f.id, fingerprint: f.fingerprint })), mode, confirmation, reviewedEmpty);
      return result.snapshot;
    });
    if (!ok || !result) return;
    setDeletionFiles(null);
    for (const id of result.removedIds) w.dispatch({ type: 'select', id, checked: false });
    if (result.failures.length) {
      w.setNotice(null);
      w.setError(`原片处理：${result.removedIds.length} 个完成，${result.failures.length} 个未完成。${result.failures.slice(0, 3).map(failure => `${deletionFiles.find(f => f.id === failure.fileId)?.name ?? failure.fileId}：${failure.message}`).join('；')}${result.failures.length > 3 ? '；其余详情见活动记录。' : ''}`);
    } else w.setNotice(`${result.removedIds.length} 个原片已${mode === 'trash' ? '移入系统回收站' : '永久删除'}，已导出片段保留。`);
  };
  const onRetry = (id: string) => { void w.run('重新分析', async () => { await api.retry(id); return api.start([id]); }); };
  const onScan = () => { void tour.track('scan', () => w.run('扫描目录', () => api.scan())); };
  const onChoose = (kind: 'source' | 'output') => { void tour.track(kind, () => w.chooseDirectory(kind)); };
  const onSave = () => { void tour.track('save', () => w.save()); };
  const onAnalyze = () => { void tour.track('analyze', () => w.run('开始分析', () => api.start(w.selected.length ? analyzeIds : undefined)), w.selected.length ? analyzeIds : queuedIds); };
  const onReview = (id: string) => { w.dispatch({ type: 'review', id }); setPage('library'); tour.reviewed(); };

  return <div className={`app-shell page-${page} ${api.mode === 'demo' ? 'demo-mode' : ''}`}>
    <Sidebar page={page} onPage={setPage} count={files.length} watchEnabled={snapshot?.settings.watchEnabled ?? false} />
    <main className="main-content">
      {api.mode === 'demo' && <div className="demo-banner"><Monitor size={16} /><span><strong>浏览器演示</strong> · 所有文件、目录和处理结果均为模拟数据。真实录像请使用桌面应用。</span><span className="demo-badge">DEMO</span></div>}
      <header className="page-header"><div><h1>{pageCopy[page].title}</h1><p>{pageCopy[page].subtitle}</p></div><div className="page-header-actions"><Button variant="ghost" size="sm" className="usage-tour-entry" data-tour="start" disabled={!snapshot || !draft || disabled} onClick={tour.start}><CircleHelp size={16} />使用引导</Button>{snapshot && <SystemChecks system={snapshot.system} demo={api.mode === 'demo'} />}<ThemeMenu /></div></header>
      <div className="workspace-messages">
        {!w.connected && <div className="message warning" role="status"><TriangleAlert size={18} /><span>本地服务暂时断开。已有配置、草稿和选择已保留，正在自动重连。</span><button onClick={() => void w.refresh()}><RefreshCw size={14} />立即重连</button></div>}
        {w.error && <div className="message error" role="alert"><TriangleAlert size={18} /><span>{w.error}</span><Button variant="ghost" size="icon" className="icon-button" aria-label="关闭错误提示" onClick={() => w.setError(null)}><X size={16} /></Button></div>}
        {w.notice && <div className="message success" role="status"><Check size={17} /><span>{w.notice}</span><Button variant="ghost" size="icon" className="icon-button" aria-label="关闭操作提示" onClick={() => w.setNotice(null)}><X size={15} /></Button></div>}
        {snapshot && <MissingTools system={snapshot.system} onSettings={() => setPage('settings')} />}
      </div>
      {!snapshot || !draft ? <div className="panel initial-loading"><span className="spinner" /><h2>{w.connected ? '正在打开本地工作空间…' : '等待本地服务连接'}</h2><p>配置与录像清单只保存在这台电脑。</p><Button variant="outline" size="default" onClick={() => void w.refresh()}><RefreshCw size={15} />重新连接</Button></div> : <>
        {page === 'library' && <>
          <DirectoryCards draft={draft} saved={snapshot.settings} dirty={w.dirty} disabled={disabled} onChange={patch => w.dispatch({ type: 'draft', patch })} onChoose={onChoose} onSave={onSave} />
          <Overview snapshot={scanning && !snapshot.scanning ? { ...snapshot, scanning: true, scanProgress: 0 } : snapshot} />
          <div className="workspace-toolbar"><div><span className={`dot ${active ? 'processing' : ''}`} />{scanning ? '正在扫描目录' : snapshot.running ? '正在处理录像' : '工作空间已就绪'}<small>最近扫描 {formatDate(snapshot.lastScanAt)}</small></div><div className="toolbar-actions" role="group" aria-label="扫描、分析与导出"><Button variant="outline" size="default" data-tour="scan" disabled={disabled || !configured} onClick={onScan}><FolderSearch size={15} />扫描目录</Button>
            {active ? <Button variant="default" size="default" data-testid="analysis-action" disabled={w.pausing || !w.connected} onClick={() => void w.pause()}><Pause size={15} />{w.pausing ? '正在暂停…' : '暂停处理'}</Button> : <Button variant={exportIds.length ? 'outline' : 'default'} size="default" className="transition-none" data-testid="analysis-action" disabled={disabled || !configured || !systemReady || (w.selected.length > 0 ? !analyzeIds.length : !queued)} onClick={onAnalyze}><Play size={15} />{w.selected.length ? `分析已选 ${analyzeIds.length} 个` : '开始分析'}</Button>}
            <Button variant={exportIds.length ? 'default' : 'outline'} size="default" className="transition-none" data-testid="bulk-export" aria-describedby="export-scope" disabled={disabled || !configured || !exportIds.length} onClick={() => onExport(exportIds)}><Download size={15} />{w.selected.length ? '导出已选' : '批量导出'}（{exportIds.length}个录像）</Button>
          </div><p className="export-scope" id="export-scope">{exportDescription}</p></div>
          <div className={`workspace-grid ${files.length ? 'has-recordings' : ''}`}><Library files={files} selected={w.selected} reviewId={w.reviewId} disabled={disabled} configured={configured} demo={api.mode === 'demo'} onSelect={(id, checked) => w.dispatch({ type: 'select', id, checked })} onSelectPage={(ids, checked) => w.dispatch({ type: 'selectPage', ids, checked })} onClear={() => w.dispatch({ type: 'clearSelection' })} onReview={onReview} onQuarantine={onQuarantine} onRestore={onRestore} onDelete={onDelete} onScan={onScan} />
            <Review key={w.reviewId ?? 'empty'} file={files.find(f => f.id === w.reviewId) ?? null} settings={snapshot.settings} api={api} disabled={disabled} onReveal={path => void w.reveal(path)} onRetry={onRetry} onExport={onExport} onQuarantine={onQuarantine} onRestore={onRestore} onDelete={onDelete} /></div>
          <footer className="workspace-footer"><span><Archive size={13} />隔离区占用 {formatBytes(snapshot.stats.quarantinedBytes)} · 隔离不会释放空间</span><span>删除需二次确认 · 默认系统回收站</span></footer>
        </>}
        {page === 'settings' && <SettingsPage draft={draft} saved={snapshot.settings} dirty={w.dirty} system={snapshot.system} disabled={disabled} onChange={patch => w.dispatch({ type: 'draft', patch })} onChoose={onChoose} onSave={onSave} onDiscard={() => w.dispatch({ type: 'discard' })} onReveal={path => void w.reveal(path)} />}
        {page === 'activity' && <ActivityPage activity={snapshot.activity} files={files} onReview={onReview} />}
      </>}
    </main>
    {dialog && <QuarantineDialog key={`${dialog.kind}-${dialog.ids.join(',')}`} kind={dialog.kind} files={dialogFiles} busy={!!w.busy} error={w.error} onClose={() => setDialog(null)} onConfirm={phrase => { void w.run(dialog.kind === 'quarantine' ? '移入隔离区' : '恢复原片', () => dialog.kind === 'quarantine' ? api.quarantine(dialogFiles.map(f => f.id), phrase) : api.restore(dialogFiles.map(f => f.id))).then(ok => { if (ok) setDialog(null); }); }} />}
    {deletionFiles && <DeleteDialog files={deletionFiles} busy={!!w.busy} error={w.error} onClose={() => setDeletionFiles(null)} onConfirm={(...args) => { void onConfirmDelete(...args); }} />}
  </div>;
}
