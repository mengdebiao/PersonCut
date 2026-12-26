import { execFileSync } from 'node:child_process';
import { lstatSync, realpathSync, rmSync, statfsSync } from 'node:fs';
import { join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)));
const args = process.argv.slice(2);
if (args.length > 1 || args.some((arg) => arg !== '--dry-run')) {
  throw new Error('用法：npm run clean:build [-- --dry-run]');
}
const dryRun = args.includes('--dry-run');

// Only generated compilation files belong here. Keep bundles and runnable tools.
const paths = ['artifacts/swift-module-cache'];
for (const profile of ['debug', 'release']) {
  for (const cache of ['build', 'deps', 'incremental', '.fingerprint', 'examples']) {
    paths.push(`src-tauri/target/${profile}/${cache}`);
  }
  for (const extension of ['a', 'rlib', 'dylib', 'so', 'dll', 'd']) {
    paths.push(`src-tauri/target/${profile}/libpersoncut_lib.${extension}`);
  }
}

function checkedPath(relative) {
  let current = root;
  for (const component of relative.split('/')) {
    current = join(current, component);
    let stat;
    try {
      stat = lstatSync(current);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    if (stat.isSymbolicLink()) {
      throw new Error(`清理路径含符号链接，已停止：${relative}`);
    }
  }
  if (!current.startsWith(root + sep)) throw new Error('清理路径超出项目目录。');
  return current;
}

// Check every path before removing anything, including absent caches' parents.
const candidates = paths.flatMap((relative) => {
  const absolute = checkedPath(relative);
  return absolute ? [{ relative, absolute }] : [];
});
const processes = process.platform === 'win32'
  ? execFileSync('tasklist', ['/FO', 'CSV', '/NH'], { encoding: 'utf8' })
    .split(/\r?\n/).map((line) => line.match(/^"([^"]+)"/)?.[1] ?? '')
  : execFileSync('ps', ['-A', '-o', 'comm='], { encoding: 'utf8' })
    .split(/\r?\n/).map((line) => line.trim().split('/').pop());
if (!dryRun && processes.some((name) => /^(cargo|rustc|swiftc|swift-frontend)(\.exe)?$/.test(name))) {
  throw new Error('检测到本机正在编译，请等编译结束后再清理。');
}

function availableBytes() {
  const stat = statfsSync(root);
  return stat.bavail * stat.bsize;
}
const before = availableBytes();
console.log(dryRun ? '预计清理以下编译缓存（预览，不删除）：' : '清理以下编译缓存：');
for (const { relative, absolute } of candidates) {
  console.log(`  ${relative}`);
  if (!dryRun) rmSync(absolute, { recursive: true, force: true, maxRetries: 3 });
}
if (!candidates.length) console.log('  没有可清理的编译缓存。');
if (!dryRun) {
  const after = availableBytes();
  console.log(`磁盘可用空间：${(before / 1024 ** 3).toFixed(2)} → ${(after / 1024 ** 3).toFixed(2)} GiB`);
  console.log(`本次磁盘可用空间净增加：${((after - before) / 1024 ** 3).toFixed(2)} GiB`);
}
console.log('保留应用包、可执行程序、历史验收记录和用户数据。下一次编译会重新生成缓存。');
