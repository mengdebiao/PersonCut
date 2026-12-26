use crate::models::Settings;
use serde::Deserialize;
use std::{
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    thread,
    time::{Duration, Instant},
};

#[derive(Debug, Clone)]
pub struct MediaInfo {
    pub duration: f64,
    pub fps: f64,
    pub width: u32,
    pub height: u32,
    pub has_audio: bool,
    pub video_codec: String,
    pub audio_codec: Option<String>,
    pub start_time: f64,
    pub has_b_frames: Option<u64>,
}
#[derive(Debug, Deserialize)]
pub struct DetectionBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub confidence: f64,
}
#[derive(Debug, Deserialize)]
pub struct Detection {
    pub frame: u64,
    pub time: f64,
    pub confidence: f64,
    pub boxes: Vec<DetectionBox>,
}
pub fn decode_detection(line: &[u8], expected: u64, fps: f64) -> Result<Detection, String> {
    let detection: Detection =
        serde_json::from_slice(line).map_err(|e| format!("检测助手输出无效 JSON：{e}"))?;
    if detection.frame != expected
        || !detection.time.is_finite()
        || (detection.time - expected as f64 / fps).abs() > 0.001
    {
        return Err("检测助手帧序列或时间戳不连续，不能将遗漏帧视为无人".into());
    }
    if !detection.confidence.is_finite() || !(0.0..=1.0).contains(&detection.confidence) {
        return Err("检测置信度无效".into());
    }
    for b in &detection.boxes {
        if [b.x, b.y, b.width, b.height, b.confidence]
            .iter()
            .any(|v| !v.is_finite() || !(0.0..=1.0).contains(v))
            || b.width <= 0.0
            || b.height <= 0.0
            || b.x + b.width > 1.001
            || b.y + b.height > 1.001
        {
            return Err("检测框坐标无效".into());
        }
    }
    if detection.boxes.is_empty() && detection.confidence != 0.0 {
        return Err("检测助手空帧置信度必须为零".into());
    }
    Ok(detection)
}
pub fn resolve_program(explicit: &Option<String>, name: &str) -> Option<PathBuf> {
    if let Some(path) = explicit {
        return Path::new(path).is_file().then(|| PathBuf::from(path));
    }
    let mut dirs =
        std::env::split_paths(&std::env::var_os("PATH").unwrap_or_default()).collect::<Vec<_>>();
    dirs.extend([
        PathBuf::from("/opt/homebrew/bin"),
        PathBuf::from("/usr/local/bin"),
        PathBuf::from("/usr/bin"),
    ]);
    dirs.into_iter().map(|d| d.join(name)).find(|p| p.is_file())
}
pub fn required(settings: &Settings, name: &str) -> Result<PathBuf, String> {
    let explicit = if name == "ffmpeg" {
        &settings.ffmpeg_path
    } else {
        &settings.ffprobe_path
    };
    resolve_program(explicit, name).ok_or_else(|| {
        format!("未找到 {name}，请安装 FFmpeg（brew install ffmpeg）或在设置中指定可执行文件")
    })
}

struct Process(Child);
impl Drop for Process {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn drain(mut pipe: impl Read + Send + 'static, limit: usize) -> thread::JoinHandle<Vec<u8>> {
    thread::spawn(move || {
        let mut result = Vec::new();
        let mut chunk = [0_u8; 8192];
        while let Ok(count) = pipe.read(&mut chunk) {
            if count == 0 {
                break;
            }
            let keep = count.min(limit.saturating_sub(result.len()));
            result.extend_from_slice(&chunk[..keep]);
        }
        result
    })
}

pub fn run_command(
    mut command: Command,
    cancel: &AtomicBool,
    timeout: Option<Duration>,
) -> Result<Vec<u8>, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut process = Process(
        command
            .spawn()
            .map_err(|e| format!("无法启动媒体工具：{e}"))?,
    );
    let stdout = drain(
        process.0.stdout.take().ok_or("媒体工具输出不可用")?,
        1_048_576,
    );
    let stderr = drain(process.0.stderr.take().ok_or("媒体工具日志不可用")?, 8192);
    let started = Instant::now();
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            break Err("处理已暂停".into());
        }
        if timeout.is_some_and(|t| started.elapsed() > t) {
            break Err("媒体工具响应超时，请检查 NAS 和文件格式".into());
        }
        match process.0.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(e) => break Err(format!("媒体工具状态读取失败：{e}")),
        }
    };
    if status.is_err() {
        let _ = process.0.kill();
        let _ = process.0.wait();
    }
    let output = stdout.join().map_err(|_| "媒体输出读取失败")?;
    let errors = stderr.join().map_err(|_| "媒体日志读取失败")?;
    let status = status?;
    if !status.success() {
        return Err(format!(
            "媒体工具处理失败（文件可能损坏、不受支持或加密）：{}",
            String::from_utf8_lossy(&errors)
        ));
    }
    Ok(output)
}

pub fn probe(settings: &Settings, path: &Path, cancel: &AtomicBool) -> Result<MediaInfo, String> {
    let mut command = Command::new(required(settings, "ffprobe")?);
    command
        .args([
            "-v",
            "error",
            "-show_streams",
            "-show_format",
            "-of",
            "json",
        ])
        .arg(path);
    let value: serde_json::Value = serde_json::from_slice(&run_command(
        command,
        cancel,
        Some(Duration::from_secs(60)),
    )?)
    .map_err(|e| format!("媒体信息无效：{e}"))?;
    let streams = value["streams"].as_array().ok_or("未找到媒体轨道")?;
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .ok_or("文件没有可解码的视频轨道")?;
    let number = |v: &serde_json::Value| {
        v.as_f64()
            .or_else(|| v.as_str().and_then(|s| s.parse::<f64>().ok()))
    };
    let duration = number(&value["format"]["duration"])
        .or_else(|| number(&video["duration"]))
        .filter(|v| v.is_finite() && *v > 0.0)
        .ok_or("无法确定视频时长，请先将原片转换为标准容器格式")?;
    let width = video["width"]
        .as_u64()
        .filter(|v| *v > 0)
        .ok_or("视频宽度无效")? as u32;
    let height = video["height"]
        .as_u64()
        .filter(|v| *v > 0)
        .ok_or("视频高度无效")? as u32;
    let rate = video["avg_frame_rate"]
        .as_str()
        .or_else(|| video["r_frame_rate"].as_str())
        .unwrap_or("0/1");
    let fps = rate
        .split_once('/')
        .and_then(|(a, b)| Some(a.parse::<f64>().ok()? / b.parse::<f64>().ok()?))
        .filter(|f| f.is_finite() && *f > 0.0)
        .unwrap_or(0.0);
    Ok(MediaInfo {
        duration,
        width,
        height,
        fps,
        has_audio: streams.iter().any(|s| s["codec_type"] == "audio"),
        video_codec: video["codec_name"].as_str().unwrap_or("").to_owned(),
        audio_codec: streams
            .iter()
            .find(|s| s["codec_type"] == "audio")
            .and_then(|s| s["codec_name"].as_str())
            .map(str::to_owned),
        start_time: number(&value["format"]["start_time"])
            .filter(|n| n.is_finite())
            .unwrap_or(0.0),
        has_b_frames: video["has_b_frames"].as_u64(),
    })
}

pub fn keyframe_times(
    settings: &Settings,
    source: &Path,
    info: &MediaInfo,
    cancel: &AtomicBool,
) -> Result<Vec<f64>, String> {
    // Packet flags and presentation timestamps avoid decoding the video just to
    // find cut boundaries. Keep the decoded path for unverified codecs and
    // indexes that cannot be interpreted safely. With reordered frames, the
    // decoded path can expose a different keyframe set (notably open GOPs).
    if matches!(info.video_codec.as_str(), "h264" | "hevc") && info.has_b_frames == Some(0) {
        match packet_keyframe_times(settings, source, info, cancel) {
            Ok(times) => return Ok(times),
            Err(_) if cancel.load(Ordering::SeqCst) => return Err("处理已暂停".into()),
            Err(_) => {}
        }
    }
    decoded_keyframe_times(settings, source, info, cancel)
}

fn packet_keyframe_times(
    settings: &Settings,
    source: &Path,
    info: &MediaInfo,
    cancel: &AtomicBool,
) -> Result<Vec<f64>, String> {
    let mut command = Command::new(required(settings, "ffprobe")?);
    command
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_packets",
            "-show_entries",
            "packet=pts_time,flags",
            "-of",
            "compact=p=0",
        ])
        .arg(source)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut process = Process(
        command
            .spawn()
            .map_err(|e| format!("无法启动媒体工具：{e}"))?,
    );
    let pipe = process.0.stdout.take().ok_or("媒体工具输出不可用")?;
    let stderr = drain(process.0.stderr.take().ok_or("媒体工具日志不可用")?, 8192);
    let start_time = info.start_time;
    let duration = info.duration;
    let (sender, receiver) = mpsc::channel();
    let reader = thread::spawn(move || {
        let result = read_packet_keyframes(BufReader::new(pipe), start_time, duration);
        if let Err(error) = &result {
            let _ = sender.send(error.clone());
        }
        result
    });
    let started = Instant::now();
    let status = loop {
        if cancel.load(Ordering::SeqCst) {
            break Err("处理已暂停".into());
        }
        if started.elapsed() > Duration::from_secs(120) {
            break Err("媒体工具响应超时，请检查 NAS 和文件格式".into());
        }
        if let Ok(error) = receiver.try_recv() {
            break Err(error);
        }
        match process.0.try_wait() {
            Ok(Some(status)) => break Ok(status),
            Ok(None) => thread::sleep(Duration::from_millis(50)),
            Err(e) => break Err(format!("媒体工具状态读取失败：{e}")),
        }
    };
    if status.is_err() {
        let _ = process.0.kill();
        let _ = process.0.wait();
    }
    let times = reader.join().map_err(|_| "媒体输出读取失败")?;
    let errors = stderr.join().map_err(|_| "媒体日志读取失败")?;
    if !status?.success() {
        return Err(format!(
            "媒体工具处理失败：{}",
            String::from_utf8_lossy(&errors)
        ));
    }
    times
}

fn read_packet_keyframes(
    mut reader: impl BufRead,
    start_time: f64,
    duration: f64,
) -> Result<Vec<f64>, String> {
    // Retain only keyframe times, not the much larger list of all video packets.
    // Bound each record and the resulting index even for malformed input.
    const MAX_LINE_BYTES: usize = 16_384;
    const MAX_KEYFRAMES: usize = 1_000_000;
    let mut line = Vec::new();
    let mut times = Vec::new();
    loop {
        line.clear();
        let count = (&mut reader)
            .take((MAX_LINE_BYTES + 1) as u64)
            .read_until(b'\n', &mut line)
            .map_err(|e| format!("关键帧索引读取失败：{e}"))?;
        if count == 0 {
            break;
        }
        if line.len() > MAX_LINE_BYTES {
            return Err("关键帧索引记录过大".into());
        }
        let text = std::str::from_utf8(&line)
            .map_err(|_| "关键帧索引不是有效文本")?
            .trim();
        if text.is_empty() {
            continue;
        }
        let mut pts = None;
        let mut flags = None;
        for field in text.split('|') {
            if let Some(value) = field.strip_prefix("pts_time=") {
                pts = Some(value);
            } else if let Some(value) = field.strip_prefix("flags=") {
                flags = Some(value);
            }
        }
        let flags = flags.ok_or("关键帧索引缺少包标记")?;
        if flags.is_empty() || flags.chars().any(|flag| !matches!(flag, 'K' | '_')) {
            return Err("关键帧索引含不可用的包标记".into());
        }
        if !flags.contains('K') {
            continue;
        }
        let time = pts
            .and_then(|value| value.parse::<f64>().ok())
            .filter(|time| time.is_finite())
            .ok_or("关键帧索引缺少有效显示时间")?
            - start_time;
        if time >= -0.001 && time < duration {
            if times.len() >= MAX_KEYFRAMES {
                return Err("关键帧索引过大，请选择精确／兼容导出".into());
            }
            times.push(time.max(0.0));
        }
    }
    finish_keyframe_times(times)
}

fn decoded_keyframe_times(
    settings: &Settings,
    source: &Path,
    info: &MediaInfo,
    cancel: &AtomicBool,
) -> Result<Vec<f64>, String> {
    let mut command = Command::new(required(settings, "ffprobe")?);
    command
        .args([
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-skip_frame",
            "nokey",
            "-show_frames",
            "-show_entries",
            "frame=best_effort_timestamp_time",
            "-of",
            "csv=p=0",
        ])
        .arg(source);
    let output = run_command(command, cancel, Some(Duration::from_secs(120)))?;
    if output.len() >= 1_048_576 {
        return Err("关键帧索引过大，请选择精确／兼容导出".into());
    }
    parse_keyframe_times(
        &String::from_utf8(output).map_err(|_| "关键帧索引不是有效文本")?,
        info.start_time,
        info.duration,
    )
}
fn parse_keyframe_times(text: &str, start_time: f64, duration: f64) -> Result<Vec<f64>, String> {
    let mut times = Vec::new();
    for line in text.lines().filter(|line| !line.trim().is_empty()) {
        let field = line.split(',').next().unwrap_or("").trim();
        let time = field
            .parse::<f64>()
            .map_err(|_| "关键帧时间无效，请选择精确／兼容导出")?
            - start_time;
        if !time.is_finite() {
            return Err("关键帧时间无效".into());
        }
        if time >= -0.001 && time < duration {
            times.push(time.max(0.0));
        }
    }
    finish_keyframe_times(times)
}

fn finish_keyframe_times(mut times: Vec<f64>) -> Result<Vec<f64>, String> {
    times.sort_by(f64::total_cmp);
    times.dedup_by(|a, b| (*a - *b).abs() < 0.000001);
    if times.is_empty() {
        return Err("未找到可用关键帧，请选择精确／兼容导出".into());
    }
    Ok(times)
}

pub fn analyze(
    settings: &Settings,
    source: &Path,
    detector: &Path,
    info: &MediaInfo,
    cancel: &AtomicBool,
    decoder_threads: usize,
    mut observation: impl FnMut(Detection) -> Result<(), String>,
) -> Result<u64, String> {
    if cancel.load(Ordering::SeqCst) {
        return Err("处理已暂停".into());
    }
    if !detector.is_file() {
        return Err("未找到 Apple Vision 检测助手，请重新安装完整 PersonCut 应用".into());
    }
    let mut ffmpeg = Command::new(required(settings, "ffmpeg")?);
    let filter = format!(
        "fps={},scale=640:360:force_original_aspect_ratio=decrease,pad=640:360:(ow-iw)/2:(oh-ih)/2,format=rgb24",
        settings.sample_fps
    );
    ffmpeg
        .args(["-nostdin", "-v", "error", "-xerror", "-threads"])
        .arg(decoder_threads.to_string())
        .args(["-filter_threads", "1", "-i"])
        .arg(source)
        .args([
            "-an", "-sn", "-dn", "-vf", &filter, "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
        ]);
    ffmpeg
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .stdin(Stdio::null());
    let mut decoder = Process(
        ffmpeg
            .spawn()
            .map_err(|e| format!("无法启动 FFmpeg：{e}"))?,
    );
    let decoder_log = drain(decoder.0.stderr.take().ok_or("无法读取 FFmpeg 日志")?, 8192);
    let raw = decoder.0.stdout.take().ok_or("FFmpeg 帧输出不可用")?;
    let mut helper = Process(
        Command::new(detector)
            .args([
                "--width",
                "640",
                "--height",
                "360",
                "--fps",
                &settings.sample_fps.to_string(),
            ])
            .stdin(Stdio::from(raw))
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|e| format!("无法启动 Apple Vision 检测助手：{e}"))?,
    );
    let helper_log = drain(helper.0.stderr.take().ok_or("无法读取检测助手日志")?, 8192);
    let out = helper.0.stdout.take().ok_or("检测助手输出不可用")?;
    let (sender, receiver) = mpsc::sync_channel::<Result<Vec<u8>, String>>(4);
    let reader = thread::spawn(move || {
        let mut reader = BufReader::new(out);
        loop {
            let mut line = Vec::new();
            let read = reader.by_ref().take(262_145).read_until(b'\n', &mut line);
            match read {
                Ok(0) => break,
                Ok(_) if line.len() > 262_144 => {
                    let _ = sender.send(Err("检测助手单帧输出过大".into()));
                    break;
                }
                Ok(_) => {
                    if sender.send(Ok(line)).is_err() {
                        break;
                    }
                }
                Err(e) => {
                    let _ = sender.send(Err(format!("无法读取检测结果：{e}")));
                    break;
                }
            }
        }
    });
    let mut count = 0;
    let mut result = Ok(());
    let mut last_frame = Instant::now();
    loop {
        if cancel.load(Ordering::SeqCst) {
            result = Err("处理已暂停".into());
            break;
        }
        match receiver.recv_timeout(Duration::from_millis(100)) {
            Ok(line) => {
                let frame =
                    line.and_then(|line| decode_detection(&line, count, settings.sample_fps));
                match frame.and_then(&mut observation) {
                    Ok(()) => {
                        count += 1;
                        last_frame = Instant::now();
                    }
                    Err(e) => {
                        result = Err(e);
                        break;
                    }
                }
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => break,
            Err(mpsc::RecvTimeoutError::Timeout) => {
                if last_frame.elapsed() > Duration::from_secs(120) {
                    result = Err("检测长时间无响应，请检查 NAS 挂载".into());
                    break;
                }
            }
        }
    }
    drop(receiver);
    if result.is_err() {
        let _ = decoder.0.kill();
        let _ = helper.0.kill();
    }
    let decoder_status = decoder
        .0
        .wait()
        .map_err(|e| format!("FFmpeg 结束失败：{e}"));
    let helper_status = helper
        .0
        .wait()
        .map_err(|e| format!("检测助手结束失败：{e}"));
    let _ = reader.join();
    let decoder_errors = decoder_log.join().unwrap_or_default();
    let helper_errors = helper_log.join().unwrap_or_default();
    result?;
    if !decoder_status?.success() {
        return Err(format!(
            "视频解码失败，原片已保留：{}",
            String::from_utf8_lossy(&decoder_errors)
        ));
    }
    if !helper_status?.success() {
        return Err(format!(
            "Apple Vision 检测失败：{}",
            String::from_utf8_lossy(&helper_errors)
        ));
    }
    let expected = (info.duration * settings.sample_fps).ceil() as u64;
    if count == 0 || count.saturating_add(1) < expected || count > expected.saturating_add(1) {
        return Err(format!(
            "检测帧数不完整（预期约 {expected}，实际 {count}），原片已保留"
        ));
    }
    Ok(count)
}

pub fn validate_clip(
    settings: &Settings,
    path: &Path,
    expected: f64,
    cancel: &AtomicBool,
) -> Result<MediaInfo, String> {
    crate::scanner::reject_symlinks(path)?;
    if std::fs::metadata(path)
        .map_err(|e| format!("导出文件不存在：{e}"))?
        .len()
        == 0
    {
        return Err("导出文件为空".into());
    }
    let info = probe(settings, path, cancel)?;
    if (info.duration - expected).abs() > 0.25_f64.max(2.0 / info.fps.max(1.0)) {
        return Err(format!(
            "导出时长校验失败：预期 {expected:.3}，实际 {:.3}",
            info.duration
        ));
    }
    let mut decode = Command::new(required(settings, "ffmpeg")?);
    decode
        .args(["-nostdin", "-v", "error", "-xerror", "-i"])
        .arg(path)
        .args(["-map", "0:v:0", "-map", "0:a?", "-f", "null", "-"]);
    run_command(decode, cancel, None)?;
    Ok(info)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::PermissionsExt;

    fn keyframe_info(codec: &str, start_time: f64) -> MediaInfo {
        MediaInfo {
            duration: 8.0,
            fps: 25.0,
            width: 320,
            height: 180,
            has_audio: false,
            video_codec: codec.into(),
            audio_codec: None,
            start_time,
            has_b_frames: Some(0),
        }
    }

    fn keyframe_probe(script: &str) -> (tempfile::TempDir, Settings) {
        let directory = tempfile::tempdir().unwrap();
        let program = directory.path().join("ffprobe");
        std::fs::write(&program, format!("#!/bin/sh\n{script}\n")).unwrap();
        std::fs::set_permissions(&program, std::fs::Permissions::from_mode(0o755)).unwrap();
        let settings = Settings {
            ffprobe_path: Some(program.to_string_lossy().into_owned()),
            ..Settings::default()
        };
        (directory, settings)
    }

    #[test]
    fn packet_index_normalizes_presentation_times_and_keeps_only_keyframes() {
        let (_directory, settings) = keyframe_probe(
            "case \"$*\" in\n*-show_packets*)\ncat <<'PACKETS'\npts_time=16.000000|flags=K__\npts_time=N/A|flags=___\npts_time=12.000000|flags=K__\npts_time=9.999500|flags=K__\npts_time=12.000000|flags=K__\npts_time=9.000000|flags=K__\npts_time=18.000000|flags=K__\nPACKETS\n;;\n*) exit 64 ;;\nesac",
        );
        assert_eq!(
            keyframe_times(
                &settings,
                Path::new("source.mp4"),
                &keyframe_info("hevc", 10.0),
                &AtomicBool::new(false),
            )
            .unwrap(),
            vec![0.0, 2.0, 6.0]
        );
    }

    #[test]
    fn packet_index_reads_past_one_megabyte_without_losing_late_keyframes() {
        let (_directory, settings) = keyframe_probe(
            "case \"$*\" in\n*-show_packets*)\nawk 'BEGIN { print \"pts_time=0.000000|flags=K__\"; for (i=0; i<80000; i++) print \"pts_time=0.040000|flags=___\"; print \"pts_time=7.000000|flags=K__\" }'\n;;\n*) exit 64 ;;\nesac",
        );
        assert_eq!(
            keyframe_times(
                &settings,
                Path::new("source.mp4"),
                &keyframe_info("h264", 0.0),
                &AtomicBool::new(false),
            )
            .unwrap(),
            vec![0.0, 7.0]
        );
    }

    #[test]
    fn unusable_packet_indexes_fall_back_to_decoded_keyframes() {
        for packets in [
            "pts_time=N/A|flags=K__",
            "pts_time=NaN|flags=K__",
            "pts_time=1.000000|flags=___",
            "pts_time=1.000000",
            "pts_time=1.000000|flags=K_C",
            "pts_time=1.000000|flags=KD_",
            "",
        ] {
            let script = format!(
                "case \"$*\" in\n*-show_packets*)\ncat <<'PACKETS'\n{packets}\nPACKETS\n;;\n*) printf '0.000000\\n2.000000\\n' ;;\nesac"
            );
            let (_directory, settings) = keyframe_probe(&script);
            assert_eq!(
                keyframe_times(
                    &settings,
                    Path::new("source.mp4"),
                    &keyframe_info("h264", 0.0),
                    &AtomicBool::new(false),
                )
                .unwrap(),
                vec![0.0, 2.0],
                "{packets}"
            );
        }
    }

    #[test]
    fn failed_packet_probe_does_not_accept_partial_index() {
        let (_directory, settings) = keyframe_probe(
            "case \"$*\" in\n*-show_packets*) printf 'pts_time=1.000000|flags=K__\\n'; exit 1 ;;\n*) printf '0.000000\\n2.000000\\n' ;;\nesac",
        );
        assert_eq!(
            keyframe_times(
                &settings,
                Path::new("source.mp4"),
                &keyframe_info("h264", 0.0),
                &AtomicBool::new(false),
            )
            .unwrap(),
            vec![0.0, 2.0]
        );
    }

    #[test]
    fn unverified_codecs_keep_the_decoded_index() {
        let (_directory, settings) = keyframe_probe(
            "case \"$*\" in\n*-show_packets*) printf 'pts_time=1.000000|flags=K__\\n' ;;\n*) printf '0.000000\\n2.000000\\n' ;;\nesac",
        );
        assert_eq!(
            keyframe_times(
                &settings,
                Path::new("source.webm"),
                &keyframe_info("vp9", 0.0),
                &AtomicBool::new(false),
            )
            .unwrap(),
            vec![0.0, 2.0]
        );
    }

    #[test]
    fn reordered_or_unknown_streams_keep_the_decoded_index() {
        for reordering in [Some(2), None] {
            let mut video = serde_json::json!({
                "codec_type": "video", "codec_name": "h264", "width": 320,
                "height": 180, "avg_frame_rate": "25/1"
            });
            if let Some(delay) = reordering {
                video["has_b_frames"] = delay.into();
            }
            let metadata = serde_json::json!({"streams": [video], "format": {"duration": "8"}});
            let script = format!(
                "case \"$*\" in\n*-show_streams*)\ncat <<'METADATA'\n{metadata}\nMETADATA\n;;\n*-show_packets*) printf 'pts_time=1.000000|flags=K__\\n' ;;\n*) printf '0.000000\\n2.000000\\n' ;;\nesac"
            );
            let (_directory, settings) = keyframe_probe(&script);
            let cancel = AtomicBool::new(false);
            let source = Path::new("source.mp4");
            let info = probe(&settings, source, &cancel).unwrap();
            assert_eq!(
                keyframe_times(&settings, source, &info, &cancel).unwrap(),
                vec![0.0, 2.0]
            );
        }
    }

    #[test]
    fn keyframe_cancellation_terminates_child_without_starting_fallback() {
        let (_directory, settings) = keyframe_probe("exec /bin/sleep 10");
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let other = cancel.clone();
        let trigger = thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            other.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        assert!(
            keyframe_times(
                &settings,
                Path::new("source.mp4"),
                &keyframe_info("h264", 0.0),
                &cancel,
            )
            .is_err()
        );
        trigger.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn skipped_frame_and_wrong_timestamp_fail() {
        assert!(
            decode_detection(
                br#"{"frame":1,"time":0.5,"confidence":0,"boxes":[]}"#,
                0,
                2.0
            )
            .is_err()
        );
        assert!(
            decode_detection(br#"{"frame":0,"time":1,"confidence":0,"boxes":[]}"#, 0, 2.0).is_err()
        );
    }
    #[test]
    fn invalid_box_coordinates_fail() {
        assert!(decode_detection(br#"{"frame":0,"time":0,"confidence":0.8,"boxes":[{"x":-1,"y":0,"width":1,"height":1,"confidence":0.8}]}"#, 0, 2.0).is_err());
    }
    #[test]
    fn empty_frame_is_a_valid_observation() {
        let result =
            decode_detection(br#"{"frame":0,"time":0,"confidence":0,"boxes":[]}"#, 0, 2.0).unwrap();
        assert!(result.boxes.is_empty());
    }
    #[test]
    fn cancellation_terminates_real_child_promptly() {
        let cancel = std::sync::Arc::new(AtomicBool::new(false));
        let other = cancel.clone();
        let trigger = thread::spawn(move || {
            thread::sleep(Duration::from_millis(100));
            other.store(true, Ordering::SeqCst);
        });
        let started = Instant::now();
        let mut command = Command::new("/bin/sleep");
        command.arg("10");
        assert!(run_command(command, &cancel, None).is_err());
        trigger.join().unwrap();
        assert!(started.elapsed() < Duration::from_secs(2));
    }
}
