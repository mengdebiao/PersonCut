import { useEffect, useRef, useState } from 'react';
import type { Driver, DriveStep, PopoverPatch } from 'driver.js';
import 'driver.js/dist/driver.css';
import type { Page } from '../components/Sidebar';
import type { useWorkspace } from './useWorkspace';

type Workspace = Pick<ReturnType<typeof useWorkspace>, 'snapshot' | 'draft' | 'dirty' | 'busy' | 'connected' | 'reviewId' | 'error'>;
type Context = Workspace & { analyzeCount: number; exportCount: number };
type Action = 'source' | 'output' | 'save' | 'scan' | 'analyze' | 'review' | 'export';
const actionStep: Record<Action, number> = { source: 0, output: 1, save: 2, scan: 3, analyze: 4, review: 5, export: 7 };
const allowedElements = ['.workspace-messages', '[data-radix-popper-content-wrapper]'];
const steps: DriveStep[] = [
  { element: '[data-tour="source-directory"]', popover: { title: '选择原片目录', side: 'bottom' } },
  { element: '[data-tour="output-directory"]', popover: { title: '选择输出目录', side: 'bottom' } },
  { element: '[data-tour="directories"]', popover: { title: '保存目录配置', side: 'bottom' } },
  { element: '[data-tour="scan"]', popover: { title: '扫描录像目录', side: 'bottom' } },
  { element: '[data-testid="analysis-action"]', allowedElements: [...allowedElements, '.library'], popover: { title: '分析人物时段', side: 'bottom' } },
  { element: '.library', popover: { title: '打开录像复核', side: 'right' } },
  { element: '.review', popover: { title: '查看保留片段', side: 'left' } },
  { element: '[data-testid="bulk-export"]', allowedElements: [...allowedElements, '.library', '.review'], popover: { title: '批量导出片段', side: 'bottom' } },
  { element: '[data-tour="output-directory"]', popover: { title: '查看输出位置', side: 'bottom' } },
];

function stepContent(index: number, c: Context): PopoverPatch {
  const files = c.snapshot?.files ?? [];
  const waiting = !!c.busy || !!c.snapshot?.running || !!c.snapshot?.scanning;
  const hasAnalysis = files.some(f => ['ready', 'empty', 'exported'].includes(f.status));
  const hasOutputs = files.some(f => f.outputs.some(o => o.verified));
  const reviewed = files.some(f => f.id === c.reviewId);
  let description = '';
  let nextBtnText = '下一步';
  let canNext = false;
  switch (index) {
    case 0:
      description = '点击文件夹按钮，选择保存原录像的目录，也可以直接输入路径。NAS 目录请先在 Finder 中挂载。选择成功后会自动进入下一步。';
      canNext = !!c.draft?.sourceDir.trim();
      nextBtnText = '使用当前目录';
      break;
    case 1:
      description = '选择导出片段的保存目录，也可以直接输入路径。它必须与原片目录分开，不能互相包含。选择成功后会自动继续。';
      canNext = !!c.draft?.outputDir.trim();
      nextBtnText = '使用当前目录';
      break;
    case 2:
      description = c.dirty ? '点击这里的「保存目录配置」。保存成功后再扫描，路径检查失败时请根据提示修改。' : '这两个目录已经保存。以后需要更换时，在这里修改并保存。';
      canNext = !c.dirty && !!c.snapshot?.settings.sourceDir && !!c.snapshot?.settings.outputDir;
      nextBtnText = '使用已保存配置';
      break;
    case 3:
      description = c.snapshot?.scanning || c.busy === '扫描目录' ? '正在扫描目录，请等待完成。' : '点击「扫描目录」收录录像，扫描完成后自动继续。只收录已稳定写入的文件；没有找到录像时，可返回检查目录。已有录像也可以直接继续。';
      canNext = files.length > 0;
      nextBtnText = '使用现有录像';
      break;
    case 4:
      description = waiting ? '正在处理，请等待分析完成。可以暂停；未完成的录像下次重新分析，引导会留在这一步。' : '点击「开始分析」检测人物时段。可先勾选少量录像，按钮会变成「分析已选」。完成后自动继续；已有分析结果可以直接查看。';
      if (!c.analyzeCount && !hasAnalysis && !waiting) description += '<br>当前没有可分析的录像，请返回扫描或调整勾选范围。';
      if (c.snapshot && (!c.snapshot.system.detectorAvailable || !c.snapshot.system.ffmpegAvailable || !c.snapshot.system.ffprobeAvailable)) description += '<br>工具尚未就绪，请退出引导，按页面提示到处理设置中检查。';
      canNext = hasAnalysis;
      nextBtnText = '查看已有结果';
      break;
    case 5:
      description = '点击录像文件名，在右侧打开复核。勾选框用于批量操作，点击文件名用于查看。可以搜索文件名或筛选状态。';
      canNext = reviewed;
      nextBtnText = '复核当前录像';
      break;
    case 6:
      description = '右侧可以预览原片、查看时间轴和保留片段。点击时间段可跳转预览；「未检测到人物」仍需人工判断。确认结果后，点击「已复核，继续」。';
      canNext = true;
      nextBtnText = '已复核，继续';
      break;
    case 7:
      description = waiting ? '正在导出，请等待所有选定录像完成。全部成功后会自动进入下一步，失败时可以重试。' : '批量导出就在顶部这里。不勾选时导出全部待导出录像，包含其他页；勾选后只导出符合条件的已选录像。右侧「导出当前录像」只处理当前复核的这一段。导出成功后自动继续。';
      canNext = !c.exportCount;
      nextBtnText = hasOutputs ? '查看已有输出' : '了解了，继续';
      if (!c.exportCount && !waiting) description += '<br>当前范围没有待导出片段。可调整勾选范围；未检测到人物的录像不会生成片段。已导出的录像需勾选后才能再次导出。';
      break;
    case 8:
      description = '生成的片段直接保存在这里显示的输出目录。导出的文件名包含实际片段时间（原名可解析时）。以后随时点击右上角「使用引导」可以重新走一遍。';
      canNext = true;
      nextBtnText = '完成引导';
      break;
  }
  return { description, nextBtnText, disableButtons: waiting || !c.connected ? ['next', 'previous'] : canNext ? [] : ['next'] };
}

// Driver.js owns the overlay, positioning, focus and navigation. This hook only
// connects steps to accepted commands and the workspace's actual completion state.
export function useUsageTour(context: Context, page: Page, onPage: (page: Page) => void) {
  const current = useRef(context);
  current.current = context;
  const instance = useRef<Driver | null>(null);
  const [session, setSession] = useState(0);
  const [index, setIndex] = useState<number | null>(null);
  const [pending, setPending] = useState<{ action: Action; ids: string[] } | null>(null);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    void import('driver.js').then(({ driver }) => {
      if (cancelled) return;
      const tour = driver({
        steps, animate: !matchMedia('(prefers-reduced-motion: reduce)').matches, duration: 180,
        showProgress: true, progressText: '{{current}} / {{total}}',
        nextBtnText: '下一步', prevBtnText: '上一步', doneBtnText: '完成引导', closeBtnLabel: '退出使用引导',
        popoverClass: 'personcut-tour', overlayOpacity: .55, overlayClickBehavior: 'none',
        stagePadding: 6, stageRadius: 10, allowClose: true,
        allowedElements,
        onHighlightStarted: (_element, _step, { index: nextIndex }) => {
          setPending(null);
          setIndex(nextIndex ?? null);
        },
        onNextClick: (_element, _step, { index: activeIndex, driver: activeDriver }) => {
          if (activeIndex === undefined) return;
          const content = stepContent(activeIndex, current.current);
          if (!content.disableButtons?.includes('next')) activeDriver.moveNext();
        },
        onDestroyed: () => {
          if (instance.current === tour) { instance.current = null; setIndex(null); setPending(null); }
          document.querySelector<HTMLButtonElement>('[data-tour="start"]')?.focus({ preventScroll: true });
        },
      });
      instance.current = tour;
      tour.drive();
      destroy = () => tour.destroy();
    });
    return () => { cancelled = true; destroy?.(); };
  }, [session]);

  useEffect(() => {
    if (page !== 'library') instance.current?.destroy();
  }, [page]);

  useEffect(() => {
    const tour = instance.current;
    if (!tour?.isActive() || index === null) return;
    tour.updatePopover(stepContent(index, context));
    tour.refresh();
    if (!pending || actionStep[pending.action] !== index) return;
    const { snapshot, busy } = context;
    if (!snapshot || busy || snapshot.running || snapshot.scanning) return;
    const targets = pending.ids.map(id => snapshot.files.find(f => f.id === id));
    const complete = pending.action === 'scan' ? snapshot.files.length > 0
      : pending.action === 'analyze' ? targets.length > 0 && targets.every(f => f && ['ready', 'empty', 'exported'].includes(f.status))
      : pending.action === 'export' ? targets.length > 0 && targets.every(f => f?.status === 'exported' && f.outputs.length > 0 && f.outputs.every(o => o.verified))
      : pending.action === 'review' ? snapshot.files.some(f => f.id === context.reviewId)
      : pending.action === 'save' ? !context.dirty
      : !!context.draft?.[pending.action === 'source' ? 'sourceDir' : 'outputDir'].trim();
    if (complete) { setPending(null); tour.moveNext(); }
  }, [context, index, pending]);

  async function track(action: Action, command: () => Promise<boolean>, ids: string[] = []) {
    const tour = instance.current;
    const activeIndex = tour?.getActiveIndex();
    const accepted = await command();
    // Ignore a late reply after closing, restarting or navigating the tour.
    if (accepted && tour && instance.current === tour && tour.isActive() && activeIndex === actionStep[action] && tour.getActiveIndex() === activeIndex) {
      setPending({ action, ids });
    }
    return accepted;
  }

  return {
    start: () => { onPage('library'); setSession(value => value + 1); },
    track,
    reviewed: () => { if (instance.current?.getActiveIndex() === actionStep.review) setPending({ action: 'review', ids: [] }); },
  };
}
