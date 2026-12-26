#!/bin/zsh
set -eu

project_dir="$(cd -- "$(dirname -- "$0")/.." && pwd -P)"
app_path="$project_dir/src-tauri/target/release/bundle/macos/PersonCut.app"
if [[ ! -d "$app_path" ]]; then
  app_path="$project_dir/artifacts/PersonCut.app"
fi
if [[ ! -d "$app_path" ]]; then
  print '尚未构建 PersonCut。请在项目目录运行 npm run desktop:build。'
  exit 1
fi
/usr/bin/open "$app_path"
