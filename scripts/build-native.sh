#!/usr/bin/env bash
set -euo pipefail
PROJECT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
ARCH="$(uname -m)"
mkdir -p "$PROJECT_DIR/src-tauri/resources" "$PROJECT_DIR/artifacts/swift-module-cache"
xcrun swiftc -O -target "${ARCH}-apple-macosx13.0" \
  -module-cache-path "$PROJECT_DIR/artifacts/swift-module-cache" \
  "$PROJECT_DIR/native/PersonDetector.swift" \
  -framework Vision -framework CoreGraphics -framework ImageIO \
  -o "$PROJECT_DIR/src-tauri/resources/personcut-detector"
printf 'Built bundled Apple Vision detector (%s).\n' "$ARCH"
