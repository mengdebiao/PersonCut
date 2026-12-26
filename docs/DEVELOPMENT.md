# 开发与验证

PersonCut 使用 Tauri、React、TypeScript、Vite、Rust 和 Apple Vision。依赖版本由 `package-lock.json`、`src-tauri/Cargo.lock` 与 `rust-toolchain.toml` 固定。

## 环境与运行

需要 Node.js 24+、Rust、Xcode Command Line Tools / Xcode，以及带 `libx264` 编码器的 FFmpeg / ffprobe。人物检测助手当前使用 macOS 的 Apple Vision。

```bash
npm ci
npm run desktop:dev
```

仅调整界面可运行 `npm run dev`。浏览器中的文件、处理结果和预览均为演示数据；真实录像使用桌面应用处理。

```bash
npm run desktop:build
```

正式应用位于 `src-tauri/target/release/bundle/macos/PersonCut.app`，也可通过 [启动脚本](../scripts/start-personcut.command) 打开。本地测试包使用 ad-hoc 签名，未做 Apple 开发者签名与公证。

桌面开发与构建会自动生成图标，并编译随包提供的 Swift 人物检测助手。品牌资产的唯一来源、生成方式见 [品牌说明](BRANDING.md)；基础控件来源见 [UI 组件说明](../src/components/ui/README.md)。

## 清理构建缓存

反复编译会积累 Rust 中间产物、调试信息和增量缓存。磁盘空间紧张时，在编译结束后运行：

```bash
npm run clean:build -- --dry-run  # 预览
npm run clean:build             # 清理
```

脚本只清理项目内的 Rust 编译缓存、中间库和 Swift 模块缓存，保留应用包、CLI、检测程序、历史验收记录和用户数据。发现清理路径含符号链接或本机正在编译时停止。当前应用仍可使用，下一次编译会重新生成缓存，耗时会增加。

## 验证

界面测试覆盖 Chrome 与 Playwright WebKit。首次运行需安装 WebKit：`npx playwright install webkit`。

```bash
npm run build
npm test
npm run test:ui
npm run native:build
python3 scripts/test-native.py
cd src-tauri
cargo test
cargo check
cargo build --bin personcut-cli
cd ..
node scripts/create-fixtures.mjs
python3 scripts/test-e2e.py
python3 scripts/test-export.py
python3 scripts/test-keyframe-index.py
```

端到端测试处理公开素材或生成素材的副本，覆盖检测、导出验证、隔离、恢复、原片保护与路径检查。真实录像的历史验收和平台限制见 [验收记录](VALIDATION.md)。

## 命令行处理

CLI 与桌面应用使用同一套引擎：

```bash
src-tauri/target/debug/personcut-cli \
  --data-dir /tmp/personcut-cli-state \
  --source "/Volumes/NAS/Recordings" \
  --output "/Volumes/NAS/PersonClips" scan

src-tauri/target/debug/personcut-cli \
  --data-dir /tmp/personcut-cli-state analyze
```

支持 `status`、`scan`、`analyze`、`export`、`quarantine`、`restore`。用 `--file-id ID` 指定录像，可重复；`--analysis-workers 1|2` 控制并发；`--export-mode fast|exact` 选择导出方式。隔离未检出人物的录像需传 `--confirmation "移入隔离区"`。结果为 JSON，错误写入 stderr。

## 性能对比

先构建两个 release 引擎，测量时避免同时编译：

```bash
python3 scripts/benchmark-analysis.py \
  --source "/path/to/representative-recordings" \
  --before "/path/to/before/personcut-cli" \
  --after "src-tauri/target/release/personcut-cli" \
  --results "artifacts/performance/comparison"
```

结果目录必须尚不存在。脚本比较分析与导出耗时，并核对检测区间和原片指纹。按样本时长折算的全天耗时不代替全天录像实测。

## 项目结构

- `src/`：React 界面、类型契约、IPC 与浏览器演示。
- `src-tauri/src/`：扫描、人物区间、任务管理、持久化、FFmpeg 与原片管理。
- `native/PersonDetector.swift`：Apple Vision 人物检测助手。
- `scripts/`：构建、图标生成、缓存清理与验证。
- `docs/`：使用、开发、验收与设计文档。
