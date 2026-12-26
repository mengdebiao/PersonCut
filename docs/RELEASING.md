# 版本发布

公开仓库以 `main` 为主分支。首次发布为 `v0.1.0`，推送版本 tag 后，GitHub Actions 在 Apple Silicon macOS 15 上测试并构建应用。

## 自动发布

1. 更新 `package.json`、`package-lock.json`、`src-tauri/tauri.conf.json`、`src-tauri/Cargo.toml` 和 `src-tauri/Cargo.lock` 的项目版本。界面自动读取 `package.json`，不再单独修改。
2. 添加对应的 `docs/releases/v版本号.md`，写明变化与安装方式。
3. 核对版本、提交代码、创建不可变的版本 tag，然后推送：

```bash
npm run release:check -- v0.1.0
git add .
git commit -m "chore: release v0.1.0"
git tag -a v0.1.0 -m "PersonCut 0.1.0"
git push origin main
git push origin v0.1.0
```

后续发布替换为新的版本号。工作流检查六处版本与 tag，运行前端、原生助手和 Rust 测试，再构建应用、验证本地签名，生成 DMG、ZIP 与 SHA-256 文件。安装包先上传到草稿 Release，完成后公开。

构建失败时可在 Actions 中重跑失败任务，或通过「Publish macOS release → Run workflow」填写已有 tag。不填写 tag 时只验证当前分支并保存安装包，不发布 Release，可在打 tag 前使用。已公开的 Release 不会被工作流覆盖；修正后发布新版本。草稿可继续补齐后发布。

## 本地备用方式

```bash
npm run desktop:build
npm run desktop:package
```

安装包位于 `artifacts/releases/v版本号/`。打包会拒绝版本不一致或签名验证失败的应用，并核对 DMG 与 ZIP；不会修改已有应用和用户录像。

当前不需要配置 Apple 签名密钥。安装包为 ad-hoc 签名测试包，未经过 Apple 公证；发布说明包含实际安装方式和限制。FFmpeg 不随包提供。
