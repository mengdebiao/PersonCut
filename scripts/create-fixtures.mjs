import { mkdir, writeFile, utimes } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const exec = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const media = path.join(root, 'artifacts', 'test-media');
const fixtures = path.join(root, 'fixtures', 'generated');
await mkdir(media, { recursive: true });
await mkdir(fixtures, { recursive: true });
const image = path.join(media, 'basketball1.png');
const response = await fetch('https://api.github.com/repos/opencv/opencv/contents/samples/data/basketball1.png?ref=4.x', {
  headers: { 'User-Agent': 'PersonCut-local-test' }, signal: AbortSignal.timeout(30000),
});
if (!response.ok) throw new Error(`Test fixture download failed: ${response.status}`);
const content = await response.json();
await writeFile(image, Buffer.from(content.content, 'base64'));
const ffmpeg = process.env.PERSONCUT_TEST_FFMPEG ?? 'ffmpeg';
const common = ['-hide_banner', '-loglevel', 'error', '-y'];
await exec(ffmpeg, [...common,
  '-f', 'lavfi', '-i', 'color=c=0x34403b:s=640x360:r=10:d=5',
  '-loop', '1', '-i', image,
  '-f', 'lavfi', '-i', 'color=c=0x34403b:s=640x360:r=10:d=5',
  '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=44100',
  '-filter_complex', '[1:v]scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,fps=10,trim=duration=5,setpts=PTS-STARTPTS[p];[0:v][p][2:v]concat=n=3:v=1:a=0[v]',
  '-map', '[v]', '-map', '3:a', '-t', '15', '-c:v', 'libx264', '-preset', 'ultrafast',
  '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', path.join(fixtures, 'person-appears.mp4'),
], { timeout: 120000 });
await exec(ffmpeg, [...common, '-f', 'lavfi', '-i', 'color=c=0x34403b:s=640x360:r=10:d=6',
  '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(fixtures, 'empty-room.mp4'),
], { timeout: 30000 });
const old = new Date(Date.now() - 600000);
for (const name of ['person-appears.mp4', 'empty-room.mp4']) await utimes(path.join(fixtures, name), old, old);
console.log('Generated positive and negative fixtures. People appear between 5 and 10 seconds.');
