import { mkdir, readFile, writeFile, copyFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const icons = join(root, 'src-tauri/icons');
const scratch = join(root, 'artifacts/brand/generated');
const source = await readFile(join(root, 'src/assets/personcut.svg'), 'utf8');
const contents = source.match(/<svg\b[^>]*>([\s\S]*)<\/svg>/)?.[1];
const mark = source.match(/<g id="personcut-mark"[\s\S]*?<\/g>/)?.[0];
const background = source.match(/<rect\b[^>]*\bfill="(#[\da-f]{6})"/i)?.[1];
if (!contents || !mark || !background) throw new Error('The brand SVG must contain the badge and personcut-mark group.');

await mkdir(scratch, { recursive: true });
await mkdir(icons, { recursive: true });
await writeFile(join(root, 'public/favicon.svg'), source);

// Keep the same badge proportions, with room around the Dock icon.
const appIcon = join(icons, 'app-icon.svg');
await writeFile(appIcon, `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024" width="1024" height="1024">\n  <g transform="translate(96 96) scale(26)">${contents}  </g>\n</svg>\n`);
const monochrome = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="4 4 24 24" width="1024" height="1024">\n${mark.replace(/#[\da-f]{6}/gi, '#000000')}\n</svg>\n`;
const markIcon = join(scratch, 'personcut-mark.svg');
await writeFile(markIcon, monochrome);

const manifest = join(scratch, 'icon-manifest.json');
await writeFile(manifest, JSON.stringify({
  default: relative(dirname(manifest), appIcon),
  bg_color: background,
  android_fg: 'personcut-mark.svg',
  android_fg_scale: 75,
  android_monochrome: 'personcut-mark.svg',
}, null, 2));

const tauri = join(root, 'node_modules/@tauri-apps/cli/tauri.js');
function generate(input, output, sizes = []) {
  const args = [tauri, 'icon', input, '--output', output];
  for (const size of sizes) args.push('--png', String(size));
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`Icon generation failed (${result.status}).`);
}

generate(manifest, icons);
generate(markIcon, join(scratch, 'tray'), [44]);
await copyFile(join(scratch, 'tray/44x44.png'), join(icons, 'tray-icon.png'));
console.log('Generated desktop, browser, mobile and monochrome menu icons from src/assets/personcut.svg.');
