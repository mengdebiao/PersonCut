#!/usr/bin/env python3
"""Verify fast-export boundaries against decoded frames across real codecs/timelines."""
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


def fingerprint(path):
    stat = path.stat()
    return stat.st_size, stat.st_mtime_ns, hashlib.sha256(path.read_bytes()).hexdigest()


def frame_hashes(path):
    text = command(['ffmpeg', '-nostdin', '-v', 'error', '-xerror', '-i', path,
                    '-map', '0:v:0', '-fps_mode', 'passthrough', '-f', 'framemd5', '-']).decode()
    return [line.split(',')[-1].strip() for line in text.splitlines()
            if line and not line.startswith('#')]


def check_case(work, name, encoding, expect_rejection=False):
    source, output, state = [work / name / part for part in ('source', 'output', 'state')]
    source.mkdir(parents=True)
    output.mkdir()
    original = source / name
    command(['ffmpeg', '-nostdin', '-v', 'error', '-f', 'lavfi', '-i',
             'testsrc2=size=320x180:rate=25:duration=8', *encoding, original])
    before = fingerprint(original)
    media = json.loads(command(['ffprobe', '-v', 'error', '-show_streams',
                                '-show_format', '-of', 'json', original]))
    duration = float(media['format']['duration'])
    start = float(media['format'].get('start_time', 0))
    # Independently obtain presentation times from the original decoded-keyframe path.
    text = command(['ffprobe', '-v', 'error', '-select_streams', 'v:0', '-skip_frame',
                    'nokey', '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time',
                    '-of', 'csv=p=0', original]).decode()
    keyframes = sorted({max(0, float(line.split(',')[0]) - start) for line in text.splitlines()
                        if line.strip() and -0.001 <= float(line.split(',')[0]) - start < duration})
    assert keyframes, name
    decoded = json.loads(command(['ffprobe', '-v', 'error', '-select_streams', 'v:0',
                                   '-show_frames', '-show_entries', 'frame=best_effort_timestamp_time',
                                   '-of', 'json', original]))['frames']
    hashes = frame_hashes(original)
    assert len(hashes) == len(decoded), name
    segments = [{'start': 3.3, 'end': 5.1, 'maxConfidence': 0.9, 'observations': 4},
                {'start': duration - 0.6, 'end': duration, 'maxConfidence': 0.9, 'observations': 2}]
    args = [CLI, '--data-dir', state, '--source', source, '--output', output, '--stable-seconds', '0']
    command([*args, 'scan'])
    manifest_path = state / 'manifest.json'
    manifest = json.loads(manifest_path.read_text())
    assert len(manifest['files']) == 1, name
    manifest['files'][0].update(status='ready', duration=duration, segments=segments)
    manifest_path.write_text(json.dumps(manifest))
    job = json.loads(command([*args, 'export']))['files'][0]
    if expect_rejection:
        assert job['status'] == 'failed' and '时长校验失败' in job.get('error', ''), (name, job)
        assert len(job['outputs']) < len(segments), name
        assert not list(output.rglob('*.partial.mp4')), name
        assert fingerprint(original) == before, name
        print(f'PASS: {name}: incompatible copy rejected by full validation; original preserved', flush=True)
        return
    assert job['status'] == 'exported', (name, job.get('error'))
    assert len(job['outputs']) == len(segments), name
    for segment, clip in zip(segments, job['outputs']):
        expected_start = max((time for time in keyframes if time <= segment['start']), default=0)
        expected_end = min((time for time in keyframes if time >= segment['end']), default=duration)
        assert (clip['sourceStart'], clip['sourceEnd']) == (expected_start, expected_end), (name, clip)
        assert clip['verified'] and clip['exportMode'] == 'fast', (name, clip)
        exported = set(frame_hashes(Path(clip['path'])))
        requested = [value for frame, value in zip(decoded, hashes)
                     if segment['start'] <= float(frame['best_effort_timestamp_time']) - start < segment['end']]
        assert requested and all(value in exported for value in requested), f'{name}: lost/recompressed frames'
    assert fingerprint(original) == before, name
    print(f'PASS: {name}: decoded boundaries, requested pixels, final interval and unchanged source', flush=True)


def main():
    h264 = ['-c:v', 'libx264', '-g', '50', '-keyint_min', '50', '-sc_threshold', '0', '-bf', '3']
    hevc = ['-c:v', 'libx265', '-x265-params',
            'log-level=error:pools=1:frame-threads=1:keyint=50:min-keyint=50:scenecut=0:bframes=3']
    cases = [
        ('h264-no-reordering.mp4', [*h264, '-bf', '0']),
        ('h264-closed.mp4', [*h264, '-x264-params', 'open-gop=0']),
        ('h264-open.mp4', [*h264, '-x264-params', 'open-gop=1']),
        ('h264-vfr.mp4', ['-vf', r'select=not(mod(n\,3))+eq(mod(n\,7)\,0)',
                          '-fps_mode', 'vfr', *h264, '-bf', '0']),
        ('h264-reordered-vfr.mp4', ['-vf', r'select=not(mod(n\,3))+eq(mod(n\,7)\,0)',
                                    '-fps_mode', 'vfr', *h264]),
        ('h264-offset.ts', [*h264, '-output_ts_offset', '10', '-mpegts_copyts', '1']),
        ('h264-negative.ts', [*h264, '-output_ts_offset', '-5', '-mpegts_copyts', '1',
                              '-avoid_negative_ts', 'disabled']),
        ('hevc-closed.mp4', [*hevc[:-1], hevc[-1] + ':open-gop=0', '-tag:v', 'hvc1']),
        ('hevc-open.mp4', [*hevc[:-1], hevc[-1] + ':open-gop=1', '-tag:v', 'hvc1']),
        ('hevc-no-reordering.mp4', [*hevc[:-1], hevc[-1] + ':bframes=0', '-tag:v', 'hvc1']),
        ('mpeg4-fallback.mp4', ['-c:v', 'mpeg4', '-g', '50', '-bf', '2']),
    ]
    failures = []
    with tempfile.TemporaryDirectory(prefix='personcut-keyframes-') as directory:
        for name, encoding in cases:
            try:
                check_case(Path(directory).resolve(), name, encoding,
                           expect_rejection=name == 'h264-reordered-vfr.mp4')
            except AssertionError as error:
                failures.append((name, str(error)))
                print(f'FAIL: {name}: {error}', flush=True)
    assert not failures, failures
    print('All keyframe-index acceptance checks passed.')


if __name__ == '__main__':
    main()
