#!/usr/bin/env bash
set -euo pipefail
project_dir="$(cd "$(dirname "$0")/.." && pwd)"
app_path="$project_dir/src-tauri/target/release/bundle/macos/PersonCut.app"
# Local ad-hoc signing seals the bundle; public distribution still requires
# an Apple Developer identity and notarization.
/usr/bin/codesign --force --deep --sign - "$app_path"
/usr/bin/codesign --verify --deep --strict "$app_path"
printf 'Verified local ad-hoc signature: %s\n' "$app_path"
