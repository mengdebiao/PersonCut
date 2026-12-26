import { useEffect } from 'react';
import type { Bridge, DesktopEvent } from '../bridge';
import type { Page } from '../components/Sidebar';
import { errorMessage } from '../format';

export function useDesktopMenu(api: Bridge, onPage: (page: Page) => void, setNotice: (notice: string | null) => void, setError: (error: string | null) => void) {
  useEffect(() => {
    if (!api.onDesktopEvent || !api.getDesktopEvent) return;
    let cancelled = false;
    let sequence = 0;
    let stop: (() => void) | undefined;
    const receive = (event: DesktopEvent) => {
      if (cancelled || event.sequence <= sequence) return;
      sequence = event.sequence;
      if (event.page) onPage(event.page);
      if (event.error) { setNotice(null); setError(event.error); }
      else if (event.notice) { setError(null); setNotice(event.notice); }
    };
    void (async () => {
      try {
        stop = await api.onDesktopEvent!(receive);
        if (cancelled) { stop(); return; }
        // Subscribe first, then recover an action chosen while the webview was loading.
        receive(await api.getDesktopEvent!());
      } catch (error) {
        if (!cancelled) setError(`无法连接原生菜单：${errorMessage(error)}`);
      }
    })();
    return () => { cancelled = true; stop?.(); };
  }, [api, onPage, setNotice, setError]);
}
