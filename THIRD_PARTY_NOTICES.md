# Third-party components

PersonCut source and generated application artwork are MIT licensed. Dependency versions are locked in package-lock.json and src-tauri/Cargo.lock. Preserve dependency license notices when redistributing compiled releases; the lockfiles enumerate the exact transitive dependency set.

- Tauri: MIT or Apache-2.0.
- React / React DOM, Vite, Lucide: MIT (Lucide artwork also includes ISC notices in the package).
- Driver.js 1.14.0 (`nilbuild/driver.js`): MIT, copyright Kamran Ahmed. Used for interactive usage tours; its notice is retained below.
- shadcn/ui component source: MIT, copyright notice retained in `src/components/ui/LICENSE`.
- Radix UI primitives, class-variance-authority, clsx, tailwind-merge and Tailwind CSS: MIT; versions and transitive dependencies are recorded in package-lock.json.
- TypeScript: Apache-2.0.
- trash-rs 5.4.2: MIT, copyright Artúr Barnabás Kovács. Uses native system recycling APIs; its license is retained below. macOS uses NSFileManager, avoiding Finder automation.
- Rust dependency licenses are recorded in each crate's package metadata; inspect the locked dependency set before a public binary release.
- Apple Vision, CoreGraphics, ImageIO and system Swift libraries: provided by the installed macOS system. PersonCut includes a small independently authored Swift bridge, not a redistributed ML model or framework.

## External FFmpeg dependency

Version 0.1 does **not** bundle FFmpeg or ffprobe binaries. It discovers an existing installation, or uses paths supplied in Settings. FFmpeg's license depends on its build options; the development Homebrew FFmpeg 8.1.1 enables GPL components, including libx264. FFmpeg is separately installed and licensed; its source, build flags and license information are available through the installed tool and the FFmpeg project. Any future release bundling it must include the applicable notices/source obligations. Export currently uses that external installation's libx264 encoder.

## Test media

`scripts/create-fixtures.mjs` optionally downloads OpenCV's public `basketball1.png` test sample via the GitHub contents API solely for local end-to-end verification. That image and the derived video are excluded from Git and the application bundle. They are not PersonCut-owned artwork and are not redistributed. Synthetic empty-frame fixtures are generated locally by FFmpeg.

## Driver.js license

The MIT License

Copyright (c) Kamran Ahmed

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in
all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN
THE SOFTWARE.

## trash-rs license

Copyright 2019 Artúr Barnabás Kovács

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and
associated documentation files (the "Software"), to deal in the Software without restriction,
including without limitation the rights to use, copy, modify, merge, publish, distribute,
sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or
substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT
NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT
OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
