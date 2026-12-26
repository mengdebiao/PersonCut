import { Activity, Library, LockKeyhole, SlidersHorizontal } from 'lucide-react';
import personcutLogo from '../assets/personcut.svg';
import { version as appVersion } from '../../package.json';

export type Page = 'library' | 'settings' | 'activity';
const pages = [
  { id: 'library' as const, label: '录像库', icon: Library },
  { id: 'settings' as const, label: '处理设置', icon: SlidersHorizontal },
  { id: 'activity' as const, label: '活动记录', icon: Activity },
];

export function Sidebar({ page, onPage, count, watchEnabled }: { page: Page; onPage: (page: Page) => void; count: number; watchEnabled: boolean }) {
  return <aside className="sidebar">
    <div className="brand"><img className="brand-icon" src={personcutLogo} width={36} height={36} alt="" aria-hidden="true" /><div>PersonCut<small>本地录像整理</small></div></div>
    <div className="nav-caption">工作空间</div>
    <nav aria-label="主导航">{pages.map(({ id, label, icon: Icon }) =>
      <button key={id} className={`nav-item ${page === id ? 'active' : ''}`} aria-label={label} aria-current={page === id ? 'page' : undefined} onClick={() => onPage(id)}>
        <Icon size={16} /><span>{label}</span>{id === 'library' && count > 0 && <span className="nav-count">{count}</span>}
      </button>)}</nav>
    <div className="sidebar-bottom">
      <div className="watch-state"><span className={`dot ${watchEnabled ? 'green' : ''}`} aria-hidden="true" /><span>{watchEnabled ? '自动扫描已开启' : '手动处理模式'}</span></div>
      <div className="local-note"><LockKeyhole size={16} aria-hidden="true" /><span>视频始终留在本地<small>电脑计算 · NAS 存储</small></span></div>
      <div className="version">版本 {appVersion}</div>
    </div>
  </aside>;
}
