#!/usr/bin/env python3
"""Export acceptance checks against real encoded media in a temporary workspace."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get('PERSONCUT_TEST_CLI', ROOT / 'src-tauri/target/debug/personcut-cli'))


def command(args):
    result = subprocess.run(list(map(str, args)), capture_output=True, timeout=180)
    assert result.returncode == 0, result.stderr.decode(errors='replace')
    return result.stdout


def frames(path):
    data = command(['ffmpeg', '-nostdin', '-v', 'error', '-i', path, '-map', '0:v:0',
                    '-f', 'framemd5', '-']).decode()
    return [line.split(',')[-1].strip() for line in data.splitlines() if not line.startswith('#')]


def main():
    with tempfile.TemporaryDirectory(prefix='personcut-export-') as directory:
        work = Path(directory).resolve()
        source, output, state = [work / name for name in ('source', 'output', 'state')]
        source.mkdir()
        output.mkdir()
        original = source / 'camera' / 'gop.mp4'
        original.parent.mkdir()
        command(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
                 'testsrc2=size=320x180:rate=25:duration=8', '-f', 'lavfi', '-i',
                 'sine=frequency=440:duration=8', '-c:v', 'libx264', '-g', '50',
                 '-keyint_min', '50', '-sc_threshold', '0', '-bf', '2', '-c:a', 'aac', original])
        original_hash = hashlib.sha256(original.read_bytes()).hexdigest()
        arguments = [CLI, '--data-dir', state, '--source', source, '--output', output, '--stable-seconds', '0']

        def run(action, *options):
            return json.loads(command(arguments + list(options) + [action]))

        run('scan')
        manifest_path = state / 'manifest.json'
        manifest = json.loads(manifest_path.read_text())
        job = manifest['files'][0]
        job.update(status='ready', duration=8.0, fps=25.0, width=320, height=180,
                   processedAt='2026-12-24T00:00:00Z', analyzedFrames=16, totalFrames=16,
                   segments=[{'start': 3.3, 'end': 5.1, 'maxConfidence': 0.9, 'observations': 4}])
        manifest_path.write_text(json.dumps(manifest))
        exported = run('export')['files'][0]
        assert exported['status'] == 'exported', exported
        clip = exported['outputs'][0]
        assert clip.get('exportMode') == 'fast', clip
        assert (clip['sourceStart'], clip['sourceEnd']) == (2.0, 6.0), clip
        fast = Path(clip['path'])
        assert fast.parent == output, fast
        assert fast.name == 'gop.mp4', fast
        assert [p.name for p in fast.parent.iterdir() if not p.name.startswith('.')] == [fast.name]
        hashes = frames(original)
        fast_hashes = frames(fast)
        # Every requested decoded frame must survive with unchanged pixels.
        assert all(value in fast_hashes for value in hashes[83:128]), 'Fast export lost or recompressed requested frames'
        assert fast_hashes[0] == hashes[50], 'Fast clip starts at wrong source keyframe'
        fast_bytes = fast.read_bytes()
        sidecar = next((output / '.personcut' / job['id']).glob('fast-*.json'))
        fast_metadata = sidecar.read_bytes()
        assert json.loads(fast_metadata)['outputs'][0]['sourceStart'] == 2.0
        assert run('export')['files'][0]['status'] == 'exported'
        assert fast.read_bytes() == fast_bytes and sidecar.read_bytes() == fast_metadata
        print('PASS: fast video copy preserves requested frames, source offsets and verified retry')

        changed = run('status', '--export-mode', 'exact')['files'][0]
        assert changed['status'] == 'ready' and changed['segments'] == job['segments'], changed
        assert not changed['outputs'] and fast.read_bytes() == fast_bytes
        exact_job = run('export')['files'][0]
        assert exact_job['status'] == 'exported', exact_job
        exact_clip = exact_job['outputs'][0]
        assert exact_clip['exportMode'] == 'exact', exact_clip
        assert (exact_clip['sourceStart'], exact_clip['sourceEnd']) == (3.3, 5.1)
        assert abs(exact_clip['duration'] - 1.8) < 0.25
        exact = Path(exact_clip['path'])
        assert exact.parent == fast.parent
        assert exact.name == 'gop-1.mp4', exact
        assert exact != fast and frames(exact)
        exact_bytes = exact.read_bytes()
        run('status', '--export-mode', 'fast')
        assert run('export')['files'][0]['outputs'][0]['path'] == str(fast)
        assert fast.read_bytes() == fast_bytes and exact.read_bytes() == exact_bytes
        assert hashlib.sha256(original.read_bytes()).hexdigest() == original_hash
        print('PASS: mode changes retain analysis, preserve both exports and reuse original fast clip')

        # Distinct sources with the same stem get numbered files in the output root.
        second_original = source / 'gop.mkv'
        second_original.write_bytes(original.read_bytes())
        run('scan')
        manifest = json.loads(manifest_path.read_text())
        second_job = next(f for f in manifest['files'] if f['name'] == 'gop.mkv')
        second_job.update(status='ready', duration=8.0, fps=25.0, width=320, height=180,
                          processedAt=job['processedAt'], analyzedFrames=16, totalFrames=16,
                          segments=job['segments'])
        manifest_path.write_text(json.dumps(manifest))
        second_export = next(f for f in run('export')['files'] if f['id'] == second_job['id'])
        assert second_export['status'] == 'exported', second_export
        second_clip = Path(second_export['outputs'][0]['path'])
        assert second_clip == output / 'gop-2.mp4', second_clip
        assert fast.read_bytes() == fast_bytes
        assert second_original.read_bytes() == original.read_bytes()
        print('PASS: matching source stems use numbered files without overwriting')

        third_original = source / 'gop.mov'
        third_original.write_bytes(original.read_bytes())
        occupied = output / 'gop-3.mp4'
        occupied.mkdir()
        (occupied / '重要文件.txt').write_bytes(b'unrelated user file')
        run('scan')
        manifest = json.loads(manifest_path.read_text())
        third_job = next(f for f in manifest['files'] if f['name'] == 'gop.mov')
        third_job.update(status='ready', duration=8.0, fps=25.0, width=320, height=180,
                         processedAt=job['processedAt'], analyzedFrames=16, totalFrames=16,
                         segments=job['segments'])
        manifest_path.write_text(json.dumps(manifest))
        third_export = next(f for f in run('export', '--file-id', third_job['id'])['files'] if f['id'] == third_job['id'])
        assert third_export['status'] == 'exported', third_export
        assert Path(third_export['outputs'][0]['path']) == output / 'gop-4.mp4'
        assert (occupied / '重要文件.txt').read_bytes() == b'unrelated user file'
        print('PASS: unrelated existing folders are preserved and skipped')

        # A legacy export is kept and a new readable output is registered.
        legacy = output / f"gop-{job['id']}" / 'fast' / 'clip-001-0000003300-0000005100.mp4'
        legacy.parent.mkdir(parents=True)
        fast.rename(legacy)
        manifest = json.loads(manifest_path.read_text())
        first_job = next(f for f in manifest['files'] if f['id'] == job['id'])
        first_job['outputs'][0]['path'] = str(legacy)
        first_job['previousOutputs'] = []
        manifest_path.write_text(json.dumps(manifest))
        migrated = next(f for f in run('export', '--file-id', job['id'])['files'] if f['id'] == job['id'])
        assert migrated['status'] == 'exported', migrated
        assert migrated['outputs'][0]['path'] == str(fast)
        assert legacy.read_bytes() == fast_bytes
        assert any(c['path'] == str(legacy) and c['verified'] for c in migrated['previousOutputs'])
        fast_bytes = fast.read_bytes()
        print('PASS: legacy clips are preserved while new exports use readable paths')

        # A file whose registration was lost is preserved and a new file is exported.
        manifest = json.loads(manifest_path.read_text())
        saved = json.loads(manifest_path.read_text())
        first_job = next(f for f in manifest['files'] if f['id'] == job['id'])
        first_job.update(status='ready', outputs=[], previousOutputs=[])
        manifest_path.write_text(json.dumps(manifest))
        fresh_export = next(f for f in run('export', '--file-id', job['id'])['files'] if f['id'] == job['id'])
        assert fresh_export['status'] == 'exported', fresh_export
        assert Path(fresh_export['outputs'][0]['path']) == output / 'gop-5.mp4', fresh_export
        assert fast.read_bytes() == fast_bytes and sidecar.read_bytes() == fast_metadata
        manifest_path.write_text(json.dumps(saved))
        print('PASS: unregistered clips are preserved without being adopted or overwritten')

        multi_original = source / 'camera' / '门口.2026.mp4'
        multi_original.write_bytes(original.read_bytes())
        run('scan')
        manifest = json.loads(manifest_path.read_text())
        multi_job = next(f for f in manifest['files'] if f['name'] == multi_original.name)
        multi_job.update(status='ready', duration=8.0, fps=25.0, width=320, height=180,
                         processedAt=job['processedAt'], analyzedFrames=16, totalFrames=16,
                         segments=[{'start': start, 'end': end, 'maxConfidence': 0.9, 'observations': 4}
                                   for start, end in [(0.1, 1.1), (3.3, 5.1), (6.3, 7.4)]])
        manifest_path.write_text(json.dumps(manifest))
        multi_export = next(f for f in run('export', '--file-id', multi_job['id'])['files'] if f['id'] == multi_job['id'])
        assert multi_export['status'] == 'exported', multi_export
        multi_paths = [Path(c['path']) for c in multi_export['outputs']]
        assert multi_paths == [output / f'门口.2026-{i}.mp4' for i in range(1, 4)], multi_paths
        multi_bytes = [p.read_bytes() for p in multi_paths]
        retried = next(f for f in run('export', '--file-id', multi_job['id'])['files'] if f['id'] == multi_job['id'])
        assert [c['path'] for c in retried['outputs']] == list(map(str, multi_paths))
        assert [p.read_bytes() for p in multi_paths] == multi_bytes
        assert hashlib.sha256(original.read_bytes()).hexdigest() == original_hash
        print('PASS: multiple segments use original-name-1/2/3 and retries reuse verified clips')

        # Camera wall-clock names follow the actual exported source boundaries.
        timed_original = source / '00_20261028114216_20261028115708.mp4'
        timed_original.write_bytes(original.read_bytes())
        run('scan')
        manifest = json.loads(manifest_path.read_text())
        timed_job = next(f for f in manifest['files'] if f['name'] == timed_original.name)
        timed_job.update(status='ready', duration=8.0, fps=25.0, width=320, height=180,
                         processedAt=job['processedAt'], analyzedFrames=16, totalFrames=16,
                         segments=multi_job['segments'])
        manifest_path.write_text(json.dumps(manifest))
        timed_export = next(f for f in run('export', '--file-id', timed_job['id'])['files'] if f['id'] == timed_job['id'])
        assert timed_export['status'] == 'exported', timed_export
        timed_paths = [Path(c['path']) for c in timed_export['outputs']]
        assert timed_paths == [output / name for name in [
            '00_20261028114216_20261028114218.mp4',
            '00_20261028114218_20261028114222.mp4',
            '00_20261028114222_20261028114224.mp4',
        ]], timed_paths
        timed_bytes = [p.read_bytes() for p in timed_paths]
        retry = next(f for f in run('export', '--file-id', timed_job['id'])['files'] if f['id'] == timed_job['id'])
        assert [c['path'] for c in retry['outputs']] == list(map(str, timed_paths))
        assert [p.read_bytes() for p in timed_paths] == timed_bytes
        assert timed_original.read_bytes() == original.read_bytes()
        exact_timed = next(f for f in run('export', '--export-mode', 'exact', '--file-id', timed_job['id'])['files']
                           if f['id'] == timed_job['id'])
        assert exact_timed['status'] == 'exported', exact_timed
        assert [Path(c['path']).name for c in exact_timed['outputs']] == [
            '00_20261028114216_20261028114218-1.mp4',
            '00_20261028114219_20261028114222.mp4',
            '00_20261028114222_20261028114224-1.mp4',
        ], exact_timed['outputs']
        assert [p.read_bytes() for p in timed_paths] == timed_bytes
        run('status', '--export-mode', 'fast')
        print('PASS: timestamp names follow actual fast/exact boundaries; verified retries and earlier clips are preserved')

        # Quarantine requires the copy's source interval to cover the detection interval.
        run('export', '--file-id', job['id'])
        manifest = json.loads(manifest_path.read_text())
        next(f for f in manifest['files'] if f['id'] == job['id'])['outputs'][0]['sourceStart'] = 4.0
        manifest_path.write_text(json.dumps(manifest))
        rejected = subprocess.run(list(map(str, arguments + ['quarantine', '--file-id', job['id']])),
                                  capture_output=True, timeout=60)
        assert rejected.returncode != 0 and original.exists()
        print('PASS: incomplete source coverage prevents quarantine')

    print('All export acceptance checks passed.')


if __name__ == '__main__':
    main()
