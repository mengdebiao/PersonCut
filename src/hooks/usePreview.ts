import { useEffect, useState } from 'react';
import type { Bridge } from '../bridge';
import { errorMessage } from '../format';

export function usePreview(api: Bridge, path: string | null) {
  const [state, setState] = useState<{ path: string | null; url: string | null; loading: boolean; error: string | null }>({ path: null, url: null, loading: false, error: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState({ path, url: null, loading: !!path && api.mode === 'native', error: null });
    if (path && api.mode === 'native') {
      void api.preview(path).then(url => { if (!cancelled) setState({ path, url, loading: false, error: null }); },
        e => { if (!cancelled) setState({ path, url: null, loading: false, error: errorMessage(e) }); });
    }
    return () => { cancelled = true; };
  }, [api, path, attempt]);
  return { ...state, url: state.path === path ? state.url : null, retry: () => setAttempt(n => n + 1) };
}
