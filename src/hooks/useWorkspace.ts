import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { Bridge } from '../bridge';
import type { Snapshot } from '../types';
import { errorMessage, validateSettings } from '../format';
import { initialWorkspace, pollDelay, workspaceReducer } from '../workspace';

export function useWorkspace(api: Bridge) {
  const [state, dispatch] = useReducer(workspaceReducer, initialWorkspace);
  const [error, setError] = useState<string | null>(null);
  const [notification, setNotification] = useState<{ message: string } | null>(null);
  const setNotice = useCallback((message: string | null) => {
    // A repeated message is a new occurrence and gets its own display time.
    setNotification(message === null ? null : { message });
  }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [pausing, setPausing] = useState(false);
  const [connected, setConnected] = useState(true);
  const lastSnapshot = useRef<Snapshot | null>(null);
  const generation = useRef(0);
  const mutating = useRef(false);
  const mounted = useRef(true);
  const polling = useRef(false);
  const pausePending = useRef(false);
  const receive = useCallback((snapshot: Snapshot, saved = false) => {
    lastSnapshot.current = snapshot;
    dispatch({ type: 'snapshot', snapshot, saved });
    setConnected(true);
    setError(previous => previous?.startsWith('无法连接本地处理服务：') ? null : previous);
  }, []);

  const refresh = useCallback(async () => {
    if (polling.current) return;
    polling.current = true;
    const version = generation.current;
    try {
      const snapshot = await api.getSnapshot();
      if (mounted.current && version === generation.current) receive(snapshot);
    } catch (e) {
      if (mounted.current && version === generation.current) {
        setConnected(false);
        setError(`无法连接本地处理服务：${errorMessage(e)}。将自动重连，已有配置与选择会保留。`);
      }
    } finally { polling.current = false; }
  }, [api, receive]);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; generation.current++; };
  }, []);

  useEffect(() => {
    if (!notification) return;
    const timer = setTimeout(() => setNotification(null), 5000);
    return () => clearTimeout(timer);
  }, [notification]);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const tick = async () => {
      await refresh();
      if (!cancelled) timer = setTimeout(tick, busy === '扫描目录' ? 1000 : pollDelay(lastSnapshot.current));
    };
    void tick();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [refresh, state.snapshot?.running, state.snapshot?.scanning, busy === '扫描目录']);

  const run = useCallback(async (label: string, command: () => Promise<Snapshot>, saved = false): Promise<boolean> => {
    if (mutating.current) return false;
    mutating.current = true; generation.current++; setBusy(label); setError(null); setNotice(null);
    try {
      const snapshot = await command();
      generation.current++;
      if (mounted.current) { receive(snapshot, saved); setNotice(label === '保存配置' ? '配置已保存。检测参数改变后，现有结果会重新排队分析。' : `${label}已提交。`); }
      return true;
    } catch (e) { if (mounted.current) setError(errorMessage(e)); return false; }
    finally { mutating.current = false; if (mounted.current) setBusy(null); }
  }, [receive, setNotice]);

  const pause = async () => {
    if (pausePending.current) return;
    pausePending.current = true; generation.current++; setPausing(true); setError(null);
    try {
      const snapshot = await api.pause();
      generation.current++;
      if (mounted.current) { receive(snapshot); setNotice('已请求暂停，正在结束当前任务。当前文件下次从头处理。'); }
    } catch (e) { if (mounted.current) setError(errorMessage(e)); }
    finally { pausePending.current = false; if (mounted.current) setPausing(false); }
  };

  const chooseDirectory = async (kind: 'source' | 'output') => {
    if (!state.draft) return false;
    try {
      const value = await api.chooseDirectory(kind, kind === 'source' ? state.draft.sourceDir : state.draft.outputDir);
      if (value) dispatch({ type: 'draft', patch: kind === 'source' ? { sourceDir: value } : { outputDir: value } });
      return !!value;
    } catch (e) { setError(`无法选择目录：${errorMessage(e)}`); return false; }
  };
  const save = async () => {
    if (!state.draft) return false;
    const problem = validateSettings(state.draft);
    if (problem) { setError(problem); return false; }
    return run('保存配置', () => api.updateSettings(state.draft!), true);
  };
  const reveal = async (path: string) => {
    try { await api.reveal(path); if (api.mode === 'demo') setNotice('模拟模式无法打开 Finder。桌面应用会定位真实的本地或 NAS 文件。'); }
    catch (e) { setError(errorMessage(e)); }
  };
  return { ...state, dispatch, error, setError, notice: notification?.message ?? null, setNotice, busy, pausing, pause, connected, refresh, run, save, chooseDirectory, reveal };
}
