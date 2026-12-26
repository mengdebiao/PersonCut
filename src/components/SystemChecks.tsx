import { Check, Cpu, HardDrive, TriangleAlert } from 'lucide-react';
import type { SystemInfo } from '../types';

export function SystemChecks({ system, demo }: { system: SystemInfo; demo: boolean }) {
  const ready = system.ffmpegAvailable && system.ffprobeAvailable;
  return <div className="system-checks" aria-label="运行环境">
    <span className={`system-chip ${system.detectorAvailable ? 'ok' : 'missing'}`} title={system.detectorPath ?? '未找到检测助手'}>
      <Cpu size={14} />Apple Vision{system.detectorAvailable ? <Check size={13} /> : <TriangleAlert size={13} />}
    </span>
    <span className={`system-chip ${ready ? 'ok' : 'missing'}`} title={`FFmpeg: ${system.ffmpegPath ?? '未找到'} / ffprobe: ${system.ffprobePath ?? '未找到'}`}>
      <HardDrive size={14} />FFmpeg{ready ? <Check size={13} /> : <TriangleAlert size={13} />}
    </span>
    {demo && <span className="chip simulated">模拟环境</span>}
  </div>;
}

export function MissingTools({ system, onSettings }: { system: SystemInfo; onSettings: () => void }) {
  const missing = [!system.detectorAvailable && 'Apple Vision 检测助手', !system.ffmpegAvailable && 'FFmpeg', !system.ffprobeAvailable && 'ffprobe'].filter(Boolean);
  if (!missing.length) return null;
  return <div className="message warning" role="status"><TriangleAlert size={18} /><span>缺少 {missing.join('、')}。请在处理设置中检查工具路径；检测助手缺失时请重新安装完整应用。</span><button onClick={onSettings}>检查环境</button></div>;
}
