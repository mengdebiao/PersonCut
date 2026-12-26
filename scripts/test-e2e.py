#!/usr/bin/env python3
"""Real-media acceptance test. Only touches temporary copies of test fixtures."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get('PERSONCUT_TEST_CLI', ROOT / 'src-tauri/target/debug/personcut-cli'))
FIXTURES = ROOT / 'fixtures/generated'


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def main():
    if not CLI.is_file():
        raise SystemExit('Build CLI first: cd src-tauri && cargo build --bin personcut-cli')
    if not (FIXTURES / 'person-appears.mp4').exists():
        raise SystemExit('Generate fixtures first: node scripts/create-fixtures.mjs')
    with tempfile.TemporaryDirectory(prefix='personcut-e2e-') as directory:
        work = Path(directory).resolve()
        source, output, state = [work / name for name in ('source', 'output', 'state')]
        source.mkdir()
        output.mkdir()
        for name in ('person-appears.mp4', 'empty-room.mp4'):
            shutil.copy2(FIXTURES / name, source / name)
        broken = source / 'corrupt.mp4'
        broken.write_bytes(b'this is intentionally not a video')
        original_hashes = {p.name: digest(p) for p in source.iterdir()}

        def run(command, *extra, success=True):
            arguments = [str(CLI), '--data-dir', str(state), '--source', str(source),
                         '--output', str(output), '--stable-seconds', '0',
                         '--pre-roll', '1', '--post-roll', '1', '--merge-gap', '1',
                         command, *map(str, extra)]
            result = subprocess.run(arguments, capture_output=True, text=True, timeout=180)
            if success:
                assert result.returncode == 0, f'{command}: {result.stderr}\n{result.stdout}'
                return json.loads(result.stdout)
            assert result.returncode != 0, f'{command} should have been rejected: {result.stdout}'
            return result.stderr

        scanned = run('scan')
        assert len(scanned['files']) == 3, scanned
        analyzed = run('analyze')
        jobs = {job['name']: job for job in analyzed['files']}
        person = jobs['person-appears.mp4']
        empty = jobs['empty-room.mp4']
        assert person['status'] == 'ready', person
        assert empty['status'] == 'empty', empty
        assert jobs['corrupt.mp4']['status'] == 'failed', jobs
        assert person['analyzedFrames'] == 30, person
        assert len(person['segments']) == 1, person
        segment = person['segments'][0]
        assert 3.5 <= segment['start'] <= 4.5 and 10 <= segment['end'] <= 11.5, segment
        assert segment['maxConfidence'] >= 0.35, segment
        for name, value in original_hashes.items():
            assert digest(source / name) == value, 'Analysis changed source bytes'
        print('PASS: real positive/negative detection, precise intervals, corrupt-file isolation; original bytes unchanged')

        # Explicit confirmation is required even after a completed negative analysis.
        run('quarantine', '--file-id', empty['id'], success=False)
        assert (source / empty['name']).exists()
        print('PASS: negative-analysis quarantine rejected without explicit confirmation')

        exported = run('export', '--file-id', person['id'])
        person = next(job for job in exported['files'] if job['id'] == person['id'])
        assert person['status'] == 'exported', person
        assert len(person['outputs']) == len(person['segments']) == 1, person
        clip = person['outputs'][0]
        clip_path = Path(clip['path'])
        assert clip_path == output / person['name'], clip_path
        assert clip['verified'] and clip_path.is_file() and clip['size'] > 0, clip
        assert clip['exportMode'] == 'fast', clip
        assert 0 <= clip['sourceStart'] <= segment['start'], clip
        assert segment['end'] <= clip['sourceEnd'] <= person['duration'], clip
        assert abs(clip['duration'] - (clip['sourceEnd'] - clip['sourceStart'])) < 0.25, clip
        decoded = subprocess.run(['ffmpeg', '-v', 'error', '-i', str(clip_path), '-f', 'null', '-'],
                                 capture_output=True, timeout=60)
        assert decoded.returncode == 0 and not decoded.stderr, decoded.stderr
        print('PASS: bounded clip export, ffprobe validation and independent full decode')

        hidden = clip_path.with_suffix('.test-hidden')
        clip_path.rename(hidden)
        run('quarantine', '--file-id', person['id'], success=False)
        assert (source / person['name']).exists()
        hidden.rename(clip_path)
        print('PASS: missing output prevents original quarantine')

        source_path = source / person['name']
        before = source_path.stat()
        os.utime(source_path, ns=(before.st_atime_ns, before.st_mtime_ns + 10_000_000_000))
        run('quarantine', '--file-id', person['id'], success=False)
        assert source_path.exists()
        os.utime(source_path, ns=(before.st_atime_ns, before.st_mtime_ns))
        print('PASS: changed source fingerprint prevents original quarantine')

        quarantined = run('quarantine', '--file-id', person['id'])
        assert not source_path.exists()
        moved = next(job for job in quarantined['files'] if job['id'] == person['id'])
        assert moved['status'] == 'quarantined', moved
        source_path.write_bytes(b'new unrelated recording at the original name')
        run('restore', '--file-id', person['id'], success=False)
        assert source_path.read_bytes() == b'new unrelated recording at the original name'
        source_path.unlink()  # App test fixture only, never a user recording.
        restored = run('restore', '--file-id', person['id'])
        assert source_path.exists() and digest(source_path) == original_hashes[person['name']]
        assert next(job for job in restored['files'] if job['id'] == person['id'])['status'] != 'quarantined'
        print('PASS: same-filesystem quarantine, no-overwrite restore guard, byte-for-byte restoration')

        run('quarantine', '--file-id', empty['id'], '--confirmation', '移入隔离区')
        assert not (source / empty['name']).exists()
        run('restore', '--file-id', empty['id'])
        assert digest(source / empty['name']) == original_hashes[empty['name']]
        assert digest(broken) == original_hashes[broken.name]
        print('PASS: explicitly reviewed negative-file quarantine/restore; failed original preserved')

    print('All real-media acceptance checks passed.')


if __name__ == '__main__':
    main()
