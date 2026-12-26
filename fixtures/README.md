# Local media fixtures

Run `node scripts/create-fixtures.mjs` after installing FFmpeg. Generated videos are ignored by Git and never included in the app bundle.

- `generated/person-appears.mp4`: 15 seconds, people shown only between 5 and 10 seconds, AAC audio. The person frame comes from OpenCV's public basketball test image downloaded via GitHub API for local verification only.
- `generated/empty-room.mp4`: 6 seconds of synthetic empty frames, no audio.

Run `python3 scripts/test-e2e.py` after `cd src-tauri && cargo build --bin personcut-cli`. It uses only temporary copies and exercises detection, invalid media isolation, exact clip export, explicit no-detection quarantine, changed-source/missing-output guards, and byte-for-byte restore.

These fixtures establish that the processing pipeline works. They do not measure night-vision, baby, occlusion, or Xiaomi-format detection accuracy. Calibrate with representative real recordings before clearing originals.
