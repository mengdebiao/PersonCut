import { Input } from './ui/input';
import { Button } from './ui/button';
import { Check, Folder, FolderOpen, Save } from 'lucide-react';
import type { Settings } from '../types';

export function DirectoryCards({ draft, saved, dirty, disabled, onChange, onChoose, onSave }: {
  draft: Settings; saved: Settings; dirty: boolean; disabled: boolean;
  onChange: (patch: Partial<Settings>) => void; onChoose: (kind: 'source' | 'output') => void; onSave: () => void;
}) {
  const dirsChanged = draft.sourceDir !== saved.sourceDir || draft.outputDir !== saved.outputDir;
  const both = !!draft.sourceDir.trim() && !!draft.outputDir.trim();
  return <section className="directory-section" data-tour="directories" aria-label="录像目录配置">
    <div className="directory-grid">{(['source', 'output'] as const).map(kind => {
      const isSource = kind === 'source';
      const title = isSource ? '原片目录' : '片段输出目录';
      const value = isSource ? draft.sourceDir : draft.outputDir;
      return <div className="directory-card" data-tour={`${kind}-directory`} key={kind}>
        <div className={`folder-symbol ${!isSource ? 'output' : ''}`}><Folder size={23} strokeWidth={1.7} /></div>
        <div className="directory-copy"><div className="directory-title">{title}<span>{isSource ? '原片保留' : '保留片段'}</span></div>
          <Input aria-label={`${title}路径`} value={value} title={value} placeholder={isSource ? '选择本地或已挂载的 NAS 文件夹' : '选择独立的输出文件夹'} disabled={disabled}
            onChange={e => onChange(isSource ? { sourceDir: e.target.value } : { outputDir: e.target.value })} />
        </div>
        <Button variant="ghost" size="icon" className="icon-button folder-choose" aria-label={`选择${title}`} title={`选择${title}`} disabled={disabled} onClick={() => onChoose(kind)}><FolderOpen size={18} /></Button>
      </div>;
    })}</div>
    {(dirty || !saved.sourceDir) && <div className="directory-save">
      <span>{!both ? '先选择两个独立目录，再保存。路径草稿会保留。' : dirsChanged ? '目录尚未保存。原片与输出目录不能相同或互相包含。' : '存在未保存的处理配置。'}</span>
      <Button variant="outline" size="sm" disabled={disabled || !both || !dirty} onClick={onSave}><Save size={14} />保存目录配置</Button>
    </div>}
    {!dirty && saved.sourceDir && <div className="directory-saved"><Check size={12} />配置已保存 · 原片与输出分开存放</div>}
  </section>;
}
