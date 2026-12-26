import { createContext, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';

export type ThemeMode = 'light' | 'dark' | 'system';
const storageKey = 'personcut-theme';
const ThemeContext = createContext<{ mode: ThemeMode; resolved: 'light' | 'dark'; setMode: (mode: ThemeMode) => void } | null>(null);

function savedMode(): ThemeMode {
  try {
    const value = localStorage.getItem(storageKey);
    return value === 'light' || value === 'dark' ? value : 'system';
  } catch { return 'system'; }
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, updateMode] = useState<ThemeMode>(savedMode);
  const [systemDark, setSystemDark] = useState(() => matchMedia('(prefers-color-scheme: dark)').matches);
  const resolved = mode === 'system' ? systemDark ? 'dark' : 'light' : mode;
  useEffect(() => {
    const query = matchMedia('(prefers-color-scheme: dark)');
    const update = () => setSystemDark(query.matches);
    update();
    query.addEventListener('change', update);
    const onStorage = (event: StorageEvent) => { if (event.key === storageKey || event.key === null) updateMode(savedMode()); };
    window.addEventListener('storage', onStorage);
    return () => { query.removeEventListener('change', update); window.removeEventListener('storage', onStorage); };
  }, []);
  useLayoutEffect(() => {
    const root = document.documentElement;
    // Apply the whole palette together; interpolated text/background pairs can
    // briefly lose contrast while switching between light and dark themes.
    root.classList.add('theme-changing');
    root.classList.toggle('dark', resolved === 'dark');
    root.dataset.theme = resolved;
    root.style.colorScheme = resolved;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#1c1c1e' : '#f6f6f7');
    let frame = requestAnimationFrame(() => {
      frame = requestAnimationFrame(() => root.classList.remove('theme-changing'));
    });
    return () => { cancelAnimationFrame(frame); root.classList.remove('theme-changing'); };
  }, [resolved]);
  useEffect(() => {
    if (isTauri()) void getCurrentWindow().setTheme(mode === 'system' ? null : mode).catch(error => console.error('无法更新窗口外观', error));
  }, [mode]);
  useEffect(() => {
    if (isTauri()) void getCurrentWindow().setBackgroundColor(resolved === 'dark' ? '#1c1c1e' : '#f6f6f7').catch(error => console.error('无法更新窗口底色', error));
  }, [resolved]);
  const setMode = (next: ThemeMode) => {
    try { localStorage.setItem(storageKey, next); } catch { /* Appearance remains usable without persistent storage. */ }
    updateMode(next);
  };
  return <ThemeContext.Provider value={{ mode, resolved, setMode }}>{children}</ThemeContext.Provider>;
}

export function useTheme() {
  const value = useContext(ThemeContext);
  if (!value) throw new Error('ThemeProvider is required');
  return value;
}
