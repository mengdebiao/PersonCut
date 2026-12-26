import { Input } from './ui/input';
import { Button } from './ui/button';
import { Check, ChevronDown, Cpu, FolderOpen, HardDrive, Save, Settings2, SlidersHorizontal } from 'lucide-react';
import type { Settings, SystemInfo } from '../types';
import { DirectoryCards } from './DirectoryCards';
import { SelectField } from './ui/select-field';
import { Switch } from './ui/switch';

function NumberField({ label, value, min, max, step = 1, unit, hint, onChange, disabled }: {
  label: string; value: number; min: number; max: number; step?: number; unit: string; hint: string;
  onChange: (value: number) => void; disabled: boolean;
}) {
  return <label className="number-field"><span>{label}</span><div><Input type="number" aria-label={label} value={Number.isFinite(value) ? value : ''} min={min} max={max} step={step} disabled={disabled} onChange={e => onChange(e.target.value === '' ? NaN : Number(e.target.value))} /><span>{unit}</span></div><small>{hint}</small></label>;
}

export function SettingsPage({ draft, saved, dirty, system, disabled, onChange, onChoose, onSave, onDiscard, onReveal }: {
  draft: Settings; saved: Settings; dirty: boolean; system: SystemInfo; disabled: boolean;
  onChange: (patch: Partial<Settings>) => void; onChoose: (kind: 'source' | 'output') => void;
  onSave: () => void; onDiscard: () => void; onReveal: (path: string) => void;
}) {
  return <div className="settings-page">
    <DirectoryCards draft={draft} saved={saved} dirty={dirty} disabled={disabled} onChange={onChange} onChoose={onChoose} onSave={onSave} />
    <div className="settings-summary-grid"><section className="panel settings-card"><div className="settings-heading"><Cpu size={19} /><div><h2>处理速度</h2><p>选择同时分析的录像数量</p></div></div>
      <label className="number-field"><span>同时分析</span><SelectField label="同时分析" value={String(draft.analysisWorkers)} disabled={disabled} onValueChange={value => onChange({ analysisWorkers: Number(value) })} options={[{ value: '2', label: '2 段录像（推荐）' }, { value: '1', label: '1 段录像（省资源）' }]} /><small>NAS 较慢或需要使用其他软件时，可选 1 段。</small></label><p className="local-setting-note">更改并发数量会保留已有分析结果。</p>
    </section>
    <section className="panel settings-card"><div className="settings-heading"><SlidersHorizontal size={19} /><div><h2>片段导出</h2><p>选择导出速度、画质和裁剪精度</p></div></div>
      <label className="number-field"><span>导出模式</span><SelectField label="导出模式" value={draft.exportMode} disabled={disabled} onValueChange={value => onChange({ exportMode: value as Settings['exportMode'] })} options={[{ value: 'fast', label: '快速复制（默认）' }, { value: 'exact', label: '精确／兼容转码（H.264）' }]} /></label><p className="export-mode-note local-setting-note">{draft.exportMode === 'fast' ? '保留原画质，边界向外对齐关键帧，可能多保留画面或整段录像；必要时将音频转换为 AAC。' : '转码为 H.264，按检测区间精确裁剪，处理时间更长。'}</p>
      <p className="local-setting-note">切换模式保留现有结果，下次导出时生效。</p>
    </section></div>
    <p className="settings-output-note">片段直接保存到输出目录：原文件名包含起止时间时，按每段实际导出时间重新命名，精确到秒。其他文件名沿用原名，多段加序号。隔离原片后，已有片段仍保留。</p>
    <div className="settings-grid"><section className="panel settings-card"><div className="settings-heading"><SlidersHorizontal size={19} /><div><h2>人物检测</h2><p>平衡处理速度与片段完整度</p></div></div>
      <div className="number-grid"><NumberField label="采样帧率" value={draft.sampleFps} min={.1} max={30} step={.1} unit="fps" hint="默认每秒 2 帧；更高的采样率会增加处理时间。" onChange={sampleFps => onChange({ sampleFps })} disabled={disabled} />
        <NumberField label="检测置信度" value={draft.confidence} min={0} max={1} step={.05} unit="0–1" hint="默认 0.35；调低可保留更多可能有人出现的区间。" onChange={confidence => onChange({ confidence })} disabled={disabled} />
        <NumberField label="前置保留" value={draft.preRoll} min={0} max={600} unit="秒" hint="检测到人之前，额外保留的时长。" onChange={preRoll => onChange({ preRoll })} disabled={disabled} />
        <NumberField label="后置保留" value={draft.postRoll} min={0} max={600} unit="秒" hint="最后一次检测到人之后，额外保留的时长。" onChange={postRoll => onChange({ postRoll })} disabled={disabled} />
        <NumberField label="片段合并间隔" value={draft.mergeGap} min={0} max={600} unit="秒" hint="相邻保留区间间隔小于此值时合并为一个片段。" onChange={mergeGap => onChange({ mergeGap })} disabled={disabled} />
      </div><div className="setting-warning">更改以上检测参数后，现有非隔离录像会清空分析结果并重新排队。原片与已写出的片段文件保留。</div>
    </section><section className="panel settings-card watch-card"><div className="settings-heading"><Settings2 size={19} /><div><h2>新录像自动处理</h2><p>适用于持续写入的摄像机目录</p></div></div>
      <label className="toggle-field"><span><strong>自动扫描与分析</strong><small>发现稳定的新文件后自动分析</small></span><Switch aria-label="自动扫描与分析" checked={draft.watchEnabled} disabled={disabled} onCheckedChange={watchEnabled => onChange({ watchEnabled })} /></label>
      <NumberField label="自动扫描间隔" value={draft.watchIntervalSeconds} min={5} max={3600} unit="秒" hint="默认 30 秒；正在处理时不会重复启动任务。" onChange={watchIntervalSeconds => onChange({ watchIntervalSeconds })} disabled={disabled} />
      <NumberField label="文件稳定等待" value={draft.stableSeconds} min={0} max={86400} unit="秒" hint="默认 120 秒，避免读入仍在写入的录像。" onChange={stableSeconds => onChange({ stableSeconds })} disabled={disabled} />
      <div className="local-setting-note"><HardDrive size={17} /><span>只自动分析，不自动隔离原片。<br />所有计算在本机完成，无云端上传。</span></div>
    </section></div>
    <details className="panel advanced-settings" open><summary><span><Settings2 size={17} />高级与运行环境</span><ChevronDown size={16} /></summary><div className="advanced-content"><div className="tool-paths"><label>FFmpeg 路径<Input aria-label="FFmpeg 路径" value={draft.ffmpegPath ?? ''} placeholder="留空时自动从系统 PATH 查找" disabled={disabled} onChange={e => onChange({ ffmpegPath: e.target.value.trim() || null })} /></label><label>ffprobe 路径<Input aria-label="ffprobe 路径" value={draft.ffprobePath ?? ''} placeholder="留空时自动从系统 PATH 查找" disabled={disabled} onChange={e => onChange({ ffprobePath: e.target.value.trim() || null })} /></label></div><div className="environment-list">
      <div><Cpu size={16} /><span>Apple Vision 检测助手</span><b className={system.detectorAvailable ? 'ok-text' : 'error-text'}>{system.detectorAvailable ? '可用' : '未找到 · 请重新安装完整应用'}</b></div>
      <div><HardDrive size={16} /><span>FFmpeg</span><b className={system.ffmpegAvailable ? 'ok-text' : 'error-text'}>{system.ffmpegAvailable ? '可用' : '未找到'}</b></div>
      <div><HardDrive size={16} /><span>ffprobe</span><b className={system.ffprobeAvailable ? 'ok-text' : 'error-text'}>{system.ffprobeAvailable ? '可用' : '未找到'}</b></div>
      <p>当前 FFmpeg：{system.ffmpegPath ?? '未找到'}<br />当前 ffprobe：{system.ffprobePath ?? '未找到'}<br />{system.platform} · {system.architecture}</p><button className="text-button" onClick={() => onReveal(system.appDataDir)}><FolderOpen size={14} />打开应用数据目录</button>
    </div></div></details>
    <div className="settings-save"><span>{disabled ? '处理进行中，请先暂停再修改配置。' : dirty ? '有未保存的更改，切换页面后仍会保留。' : <><Check size={14} />配置已保存</>}</span><div><Button variant="outline" size="default" disabled={disabled || !dirty} onClick={onDiscard}>撤销更改</Button><Button variant="default" size="default" disabled={disabled || !dirty} onClick={onSave}><Save size={15} />保存配置</Button></div></div>
  </div>;
}
