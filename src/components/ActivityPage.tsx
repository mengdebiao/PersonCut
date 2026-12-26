import { Button } from './ui/button';
import { useMemo, useState } from 'react';
import { ArrowUpRight, Check, CircleAlert, Clock3, Info, TriangleAlert } from 'lucide-react';
import type { Activity, FileJob } from '../types';
import { formatDate } from '../format';
import { SelectField } from './ui/select-field';

const levels = { info: { label: '信息', Icon: Info, className: 'activity-info' }, success: { label: '完成', Icon: Check, className: 'activity-success' }, warning: { label: '提醒', Icon: TriangleAlert, className: 'activity-warning' }, error: { label: '错误', Icon: CircleAlert, className: 'activity-error' } };

export function ActivityPage({ activity, files, onReview }: { activity: Activity[]; files: FileJob[]; onReview: (id: string) => void }) {
  const [level, setLevel] = useState<Activity['level'] | 'all'>('all');
  const [page, setPage] = useState(1);
  const filtered = useMemo(() => activity
    .filter(a => level === 'all' || a.level === level)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)), [activity, level]);
  const pages = Math.max(1, Math.ceil(filtered.length / 50));
  const currentPage = Math.min(page, pages);
  const fileIds = useMemo(() => new Set(files.map(f => f.id)), [files]);
  return <section className="panel activity-page" aria-label="处理活动记录"><div className="panel-heading"><div><h2>最近活动 <span>{activity.length}</span></h2><p>扫描、分析、导出与手动整理，均记录在本机</p></div><SelectField label="筛选活动级别" className="activity-filter" value={level} onValueChange={value => { setLevel(value as Activity['level'] | 'all'); setPage(1); }} options={[{ value: 'all', label: '全部记录' }, ...Object.entries(levels).map(([value, { label }]) => ({ value, label }))]} /></div>
    {filtered.length ? <div className="activity-list">{filtered.slice((currentPage - 1) * 50, currentPage * 50).map(a => {
      const { label, Icon, className } = levels[a.level] ?? levels.info;
      return <article className={`activity-item ${className}`} key={a.id}><span className="activity-icon"><Icon size={16} /></span><div><div className="activity-line"><span className="activity-level">{label}</span><time dateTime={a.at}>{formatDate(a.at)}</time></div><p>{a.message}</p></div>{a.fileId && fileIds.has(a.fileId) && <button className="text-button" onClick={() => onReview(a.fileId!)}>查看录像<ArrowUpRight size={13} /></button>}</article>;
    })}</div> : <div className="empty-state activity-empty"><Clock3 size={29} strokeWidth={1.5} /><h3>暂无{level === 'all' ? '活动' : levels[level].label}记录</h3><p>扫描和处理录像后，操作记录会显示在这里。</p></div>}
    <div className="pagination"><span>共 {filtered.length} 条 · 仅存储在本机</span><div><Button variant="outline" size="sm" disabled={currentPage <= 1} onClick={() => setPage(currentPage - 1)}>上一页</Button><span>{currentPage} / {pages}</span><Button variant="outline" size="sm" disabled={currentPage >= pages} onClick={() => setPage(currentPage + 1)}>下一页</Button></div></div>
  </section>;
}
