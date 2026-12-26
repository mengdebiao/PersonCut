// Apply the saved appearance before the first paint, including in Tauri's WebView.
(() => {
  let mode = 'system';
  try {
    const saved = localStorage.getItem('personcut-theme');
    if (saved === 'light' || saved === 'dark') mode = saved;
  } catch { /* Storage may be unavailable; follow the system. */ }
  const dark = mode === 'dark' || (mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
  const root = document.documentElement;
  root.classList.toggle('dark', dark);
  root.dataset.theme = dark ? 'dark' : 'light';
  root.style.colorScheme = dark ? 'dark' : 'light';
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#1c1c1e' : '#f6f6f7');
})();
