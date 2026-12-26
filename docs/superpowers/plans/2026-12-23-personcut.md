# PersonCut Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship an actual macOS desktop MVP that detects people in NAS video files, previews intervals, exports clips, and safely quarantines reviewed originals.

**Architecture:** Tauri/React frontend with a sequential Rust job engine and bundled Swift Vision detector. Folder-based local processing and atomic persistent manifest; original files preserved until explicit quarantine.

**Tech Stack:** Exact stable versions in package.json and Cargo.toml; Rust 1.100.1; installed Apple Swift/SDK; external FFmpeg 8.1.1.

**Spec:** docs/superpowers/specs/2026-12-23-personcut-design.md

## Global Constraints

- Work only within this repository.
- Shared camelCase JSON interfaces are defined in src/types.ts.
- No cloud uploads, automatic original cleanup, or permanent deletion.
- Original and output directories must be distinct and nonoverlapping, with no symlink traversal.
- All children must exit cleanly on pause/failure; no unbounded video/frame buffering.
- No questions to the user: choose reasonable reversible defaults and record material choices.
- Exact stable dependency pins and lockfiles; test real media and launch the bundled app.

### Task 1: Rust processing engine and command bridge

**Files:** src-tauri/src/{lib.rs,main.rs,models.rs,intervals.rs,store.rs,scanner.rs,media.rs,engine.rs,commands.rs}, src-tauri/src/bin/personcut-cli.rs; Rust tests inside modules.

**Interfaces:** Consume src/types.ts and detector NDJSON defined in spec. Produce Tauri commands get_snapshot, update_settings(settings), scan_source, start_analysis(fileIds?), pause_analysis, retry_file(fileId), export_files(fileIds), quarantine_files(fileIds,confirmation), restore_files(fileIds), reveal_path(path), preview_path(path). Engine must be reusable by a headless CLI using --data-dir, --source, --output options with scan/analyze/export/quarantine/restore/status subcommands. A root controller builds the native helper and UI in later tasks; Rust commands must provide clear missing-dependency errors before those exist.

- [ ] Add interval and path-safety regression tests before implementing their functions; expected [5,8] and [9,12] with gap 2 merge to [5,12], clamp pads to [0,duration], empty inputs stay empty, overlap paths rejected.
- [ ] Implement interval planning, validated settings, scanner and durable manifest recovery.
- [ ] Implement bounded ffmpeg/helper pipeline, ffprobe metadata, cancellation and source-stability checks; progress saved periodically, no-detection stored as empty, complete analyzed files as ready.
- [ ] Implement export temp files, decode verification and metadata, guarded quarantine/restore; never overwrite existing source/output on restore.
- [ ] Wire IPC, system environment report, scoped asset preview and user-folder reveal, headless CLI.
- [ ] Run cargo test and cargo check, inspect own diff, write task report, commit only owned Rust files.

### Task 2: Chinese desktop frontend

**Files:** src/{main.tsx,App.tsx,styles.css,bridge.ts,demo.ts,format.ts}, src/components/*, src/*.test.ts, tests/ui.spec.ts, playwright.config.ts.

**Interfaces:** Consume src/types.ts and Task 1 command names. refresh get_snapshot every 1 s while worker active and every 3 s idle; recover gracefully from disconnected bridge. src/types.ts is binding unless a concrete backend incompatibility is reported to controller. File selection must survive polls and be pruned when files disappear. Folder dialogs use @tauri-apps/plugin-dialog; browser demo explicitly simulated.

- [ ] Add formatting/interval UI utility tests for GB/duration and timeline boundaries.
- [ ] Implement typed IPC bridge with explicit browser demo fallback; show environment indicator, folder chooser, library/filter, bulk actions and live progress.
- [ ] Implement real local video preview via preview_path then convertFileSrc, timeline seeking, listed intervals, exported clip preview and reveal; no mock media in native app.
- [ ] Implement validated settings and log pages; watch mode; accessible confirmation dialog with exact Chinese phrase for no-detection quarantine and restore action.
- [ ] Style a polished light desktop layout using CSS and lucide icons, responsive down to 1060x720; meaningful empty/loading/error states.
- [ ] Run npm run build, npm test, browser tests; write report and commit only owned frontend files.

### Task 3: Native detector, packaging, integration and documentation

**Files:** native/PersonDetector.swift, scripts/build-native.sh, scripts/*, fixtures/*, README.md, LICENSE, THIRD_PARTY_NOTICES.md, src-tauri/icons/*.

**Interfaces:** Executable src-tauri/resources/personcut-detector --width 640 --height 360 --fps 2, stdin exact RGB24 frames, stdout NDJSON spec, diagnostics stderr, nonzero exit on truncated input/invalid args. Bundle mapping resources/personcut-detector -> personcut-detector.

- [ ] Implement bounded synchronous Swift Vision human rectangle detection, full-body plus upper-body coverage, confidence max and boxes, all frames emitted with accurate timestamps.
- [ ] Build via xcrun swiftc -O with installed stable SDK, verify no external model network, run blank/truncation/invalid argument tests.
- [ ] Generate nonpersonal sample footage or use a public documented person fixture solely for local verification, exercise real CLI analyze/export/quarantine/restore and corrupt-file isolation.
- [ ] Generate icon, bundle .app, launch and verify native window; perform UI review and fix material integration issues.
- [ ] Write Chinese README, quick-start launcher, MIT license and external FFmpeg notices; finish with tests/check/build, commit and present usable app path.
