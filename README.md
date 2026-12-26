# PersonCut

**留住重要时刻。** 在 Mac 上整理本地或 NAS 录像，检测人物出现的时段，导出值得保留的片段。

录像与人物检测均在本机处理。NAS 只需挂载为普通目录，无需接入摄像头账号或部署 AI 服务。

## 主要功能

- **检测与复核**：Apple Vision 人物检测，查看原片、时间轴和保留区间。
- **批量导出**：支持全部或勾选导出，可选原画质快速复制、精确 H.264 转码；原文件名包含起止时间时，按片段实际时间命名。
- **持续处理**：暂停与继续、自动扫描新录像、活动记录和 macOS 菜单栏操作。
- **整理原片**：隔离与恢复、系统回收站和永久删除；删除前二次确认。

## 界面预览

以下为当前版本的演示数据截图，点击图片可查看大图。

| 页面 | 明亮模式 | 暗黑模式 |
| --- | --- | --- |
| 录像库与复核 | ![录像库与复核 · 明亮模式](docs/screenshots/library-light.png) | ![录像库与复核 · 暗黑模式](docs/screenshots/library-dark.png) |
| 处理设置 | ![处理设置 · 明亮模式](docs/screenshots/settings-light.png) | ![处理设置 · 暗黑模式](docs/screenshots/settings-dark.png) |
| 活动记录 | ![活动记录 · 明亮模式](docs/screenshots/activity-light.png) | ![活动记录 · 暗黑模式](docs/screenshots/activity-dark.png) |

<details>
<summary>使用引导与删除确认</summary>

| 分步操作引导 | 原片删除确认 |
| --- | --- |
| ![使用引导 · 明亮模式](docs/screenshots/guide-light.png) | ![原片删除确认 · 暗黑模式](docs/screenshots/delete-dark.png) |

</details>

## 开始使用

安装包见 [GitHub Releases](https://github.com/mengdebiao/PersonCut/releases/latest)。

当前应用包适用于 **macOS 13+、Apple Silicon**，需要 FFmpeg 和 ffprobe。可用 `brew install ffmpeg` 安装；NAS 目录先在 Finder 中连接。

1. 打开已构建的 `PersonCut.app`，点击右上角「使用引导」。
2. 选择原片目录和独立的片段输出目录，保存配置。
3. 点击「扫描目录」「开始分析」，选择录像复核保留时段。
4. 点击顶部「批量导出」；勾选录像后可「导出已选」。确认成片后再整理原片。

人物检测可能漏检，请人工复核。隔离和回收站仍占存储空间，永久删除无法在软件内恢复。

详细操作见 [快速上手](docs/QUICK_START.md)，已验证范围见 [验收记录](docs/VALIDATION.md)。

## 开发

需要 Node.js 24+、Rust 和 Xcode Command Line Tools / Xcode。

```bash
npm ci
npm run desktop:dev    # 开发桌面应用
npm run desktop:build  # 构建 Mac 应用
npm run dev            # 仅预览界面（演示数据）
npm run clean:build    # 清理编译缓存，保留应用包
```

构建产物：`src-tauri/target/release/bundle/macos/PersonCut.app`。清理后下次编译会重建缓存。

开发、测试与 CLI 用法见 [开发说明](docs/DEVELOPMENT.md)，版本流程见 [发布说明](docs/RELEASING.md)，图标维护见 [品牌说明](docs/BRANDING.md)。

## 开源许可

[MIT](LICENSE) · [第三方组件说明](THIRD_PARTY_NOTICES.md)
