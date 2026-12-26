#!/usr/bin/env python3
"""Exercise the real Vision helper, its stream protocol and strict failures."""
import json
import pathlib
import subprocess
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
BIN = ROOT / 'src-tauri/resources/personcut-detector'


class NativeDetectorTests(unittest.TestCase):
    def test_all_blank_frames_emit_negatives_with_correct_times(self):
        result = subprocess.run([str(BIN), '--width', '320', '--height', '180', '--fps', '2'],
                                input=bytes(320 * 180 * 3 * 3), capture_output=True, timeout=90)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        frames = [json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual([item['frame'] for item in frames], [0, 1, 2])
        self.assertEqual([item['time'] for item in frames], [0, 0.5, 1])
        self.assertTrue(all(item['confidence'] == 0 and item['boxes'] == [] for item in frames))

    def test_empty_stream_is_clean_eof(self):
        result = subprocess.run([str(BIN)], input=b'', capture_output=True, timeout=10)
        self.assertEqual(result.returncode, 0)
        self.assertEqual(result.stdout, b'')

    def test_truncated_frame_is_an_error(self):
        result = subprocess.run([str(BIN)], input=b'broken-frame', capture_output=True, timeout=10)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn(b'Truncated RGB24 frame', result.stderr)
        self.assertEqual(result.stdout, b'')

    def test_invalid_options_fail(self):
        for options in [['--width', '0'], ['--height', '-1'], ['--fps', 'nan'],
                        ['--fps', '0'], ['--fps'], ['--unknown', 'value']]:
            with self.subTest(options=options):
                result = subprocess.run([str(BIN), *options], input=b'', capture_output=True, timeout=10)
                self.assertNotEqual(result.returncode, 0)
                self.assertEqual(result.stdout, b'')

    @unittest.skipUnless((ROOT / 'artifacts/test-media/basketball1.png').exists(),
                         'Optional public positive fixture not downloaded')
    def test_positive_boxes_are_clipped_to_frame(self):
        result = subprocess.run([str(BIN), '--image', str(ROOT / 'artifacts/test-media/basketball1.png')],
                                capture_output=True, timeout=30)
        self.assertEqual(result.returncode, 0, result.stderr.decode())
        observation = json.loads(result.stdout)
        self.assertGreaterEqual(observation['confidence'], 0.35)
        self.assertTrue(observation['boxes'])
        for box in observation['boxes']:
            self.assertGreaterEqual(box['x'], 0)
            self.assertGreaterEqual(box['y'], 0)
            self.assertGreater(box['width'], 0)
            self.assertGreater(box['height'], 0)
            self.assertLessEqual(box['x'] + box['width'], 1)
            self.assertLessEqual(box['y'] + box['height'], 1)


if __name__ == '__main__':
    unittest.main(verbosity=2)
