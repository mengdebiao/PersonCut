#!/usr/bin/env bash
set -euo pipefail

project_dir="$(cd "$(dirname "$0")/.." && pwd)"
cd "$project_dir"
node scripts/check-version.mjs
version="$(node -p "require('./package.json').version")"
app_path="$project_dir/src-tauri/target/release/bundle/macos/PersonCut.app"
if [[ ! -d "$app_path" ]]; then
  printf '请先运行 npm run desktop:build。\n' >&2
  exit 1
fi
bundle_version="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$app_path/Contents/Info.plist")"
if [[ "$bundle_version" != "$version" ]]; then
  printf '应用版本 %s 与源码版本 %s 不一致，请重新构建。\n' "$bundle_version" "$version" >&2
  exit 1
fi
/usr/bin/codesign --verify --deep --strict "$app_path"
architecture="$(/usr/bin/lipo -archs "$app_path/Contents/MacOS/personcut")"
case "$architecture" in
  arm64) artifact_arch=aarch64 ;;
  x86_64) artifact_arch=x64 ;;
  *) printf '不支持的安装包架构：%s\n' "$architecture" >&2; exit 1 ;;
esac

release_dir="$project_dir/artifacts/releases/v$version"
mkdir -p "$release_dir"
staging="$(mktemp -d "${TMPDIR:-/tmp}/personcut-package.XXXXXX")"
trap 'rm -rf "$staging"' EXIT
/usr/bin/ditto "$app_path" "$staging/PersonCut.app"
ln -s /Applications "$staging/Applications"
base_name="PersonCut_${version}_${artifact_arch}"
zip_path="$release_dir/$base_name.app.zip"
dmg_path="$release_dir/$base_name.dmg"
/usr/bin/ditto -c -k --sequesterRsrc --keepParent "$app_path" "$zip_path"
/usr/bin/hdiutil create -volname PersonCut -srcfolder "$staging" -format UDZO -ov "$dmg_path"
/usr/bin/hdiutil verify "$dmg_path"
/usr/bin/unzip -t "$zip_path" >/dev/null
cd "$release_dir"
/usr/bin/shasum -a 256 "$base_name.dmg" "$base_name.app.zip" > SHA256SUMS.txt
printf '已生成并验证安装包：%s\n' "$release_dir"
