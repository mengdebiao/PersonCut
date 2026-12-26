import { readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const json = (path) => JSON.parse(read(path));
const pkg = json('package.json');
const lock = json('package-lock.json');
const versions = {
  'package.json': pkg.version,
  'package-lock.json': lock.version,
  'package-lock.json root package': lock.packages[''].version,
  'src-tauri/tauri.conf.json': json('src-tauri/tauri.conf.json').version,
  'src-tauri/Cargo.toml': read('src-tauri/Cargo.toml').match(/\[package\][\s\S]*?^version\s*=\s*"([^"]+)"/m)?.[1],
  'src-tauri/Cargo.lock': read('src-tauri/Cargo.lock').match(/^name = "personcut"\r?\nversion = "([^"]+)"/m)?.[1],
};
if (!/^\d+\.\d+\.\d+$/.test(pkg.version)) throw new Error('发布版本需要使用 major.minor.patch 格式。');
for (const [path, version] of Object.entries(versions)) {
  if (version !== pkg.version) throw new Error(`${path} 版本为 ${version}，应为 ${pkg.version}。`);
}
const tag = process.argv[2];
if (process.argv.length > 3 || tag !== undefined && tag !== `v${pkg.version}`) {
  throw new Error(`发布 tag 应为 v${pkg.version}。`);
}
if (tag) read(`docs/releases/${tag}.md`);
console.log(`六处版本一致：${pkg.version}${tag ? `，发布 tag：${tag}` : ''}。`);
