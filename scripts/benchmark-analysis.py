#!/usr/bin/env python3
"""Compare release engines on the same local recordings, without compiling during runs."""
import argparse
import hashlib
import json
import resource
import subprocess
import time
from pathlib import Path


def fingerprint(path):
    before = path.stat()
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b''):
            digest.update(chunk)
    return [before.st_size, before.st_mtime_ns, digest.hexdigest()]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--source', required=True, type=Path)
    parser.add_argument('--before', required=True, type=Path)
    parser.add_argument('--after', required=True, type=Path)
    parser.add_argument('--results', required=True, type=Path)
    args = parser.parse_args()
    source = args.source.resolve(strict=True)
    results = args.results.resolve()
    results.mkdir(parents=True, exist_ok=False)
    files = sorted(source.rglob('*.mp4'))
    assert files, 'No MP4 recordings found'
    originals = {str(p.relative_to(source)): fingerprint(p) for p in files}
    report = {'sourceFingerprints': originals, 'runs': {}}
    for label, binary in [('before', args.before), ('after', args.after)]:
        work = results / label
        output = work / 'clips'
        output.mkdir(parents=True)
        common = [str(binary.resolve(strict=True)), '--data-dir', str(work / 'state'),
                  '--source', str(source), '--output', str(output), '--stable-seconds', '0']
        if label == 'after':
            common += ['--analysis-workers', '2']
        snapshots = {}
        timing = {}
        for action in ['scan', 'analyze', 'export']:
            usage = resource.getrusage(resource.RUSAGE_CHILDREN)
            cpu_before = usage.ru_utime + usage.ru_stime
            started = time.monotonic()
            print(f'{label}: {action} started', flush=True)
            process = subprocess.run(common + [action], capture_output=True, text=True, timeout=3600)
            elapsed = time.monotonic() - started
            assert process.returncode == 0, process.stderr
            snapshot = json.loads(process.stdout)
            assert all(f['status'] != 'failed' for f in snapshot['files']), snapshot['files']
            snapshots[action] = snapshot
            (work / f'{action}.json').write_text(process.stdout)
            usage = resource.getrusage(resource.RUSAGE_CHILDREN)
            timing[action] = {'wallSeconds': elapsed,
                              'averageCpuPercent': 100 * (usage.ru_utime + usage.ru_stime - cpu_before) / elapsed}
            print(f'{label}: {action} {elapsed:.3f}s', flush=True)
        total_duration = snapshots['analyze']['stats']['totalDuration']
        timing['videoSeconds'] = total_duration
        timing['estimated24HourSeconds'] = 86400 * (timing['analyze']['wallSeconds'] + timing['export']['wallSeconds']) / total_duration
        report['runs'][label] = timing
        (results / 'report.json').write_text(json.dumps(report, indent=2))
    before = {f['relativePath']: f for f in json.loads((results / 'before/analyze.json').read_text())['files']}
    after = {f['relativePath']: f for f in json.loads((results / 'after/analyze.json').read_text())['files']}
    assert before.keys() == after.keys() == originals.keys()
    for name in before:
        assert before[name]['status'] == after[name]['status'], name
        assert before[name]['analyzedFrames'] == after[name]['analyzedFrames'], name
        assert before[name]['segments'] == after[name]['segments'], name
    assert originals == {str(p.relative_to(source)): fingerprint(p) for p in files}, 'Original recordings changed'
    report['identicalAnalysisResults'] = True
    report['originalsUnchanged'] = True
    report['analysisThroughputGain'] = report['runs']['before']['analyze']['wallSeconds'] / report['runs']['after']['analyze']['wallSeconds']
    report['totalTimeReductionPercent'] = 100 * (1 - report['runs']['after']['estimated24HourSeconds'] / report['runs']['before']['estimated24HourSeconds'])
    (results / 'report.json').write_text(json.dumps(report, indent=2))
    print(json.dumps(report['runs'], indent=2), flush=True)
    print('PASS: identical detection results and original SHA-256/size/mtime', flush=True)


if __name__ == '__main__':
    main()
