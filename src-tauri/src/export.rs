use crate::{
    media,
    models::{ExportMode, Segment, Settings},
};
use std::{
    path::Path,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
};

#[derive(Debug, Clone, Copy)]
pub struct ClipPlan {
    pub mode: ExportMode,
    pub start: f64,
    pub end: f64,
}

pub fn plan_clip(
    mode: ExportMode,
    segment: &Segment,
    duration: f64,
    keyframes: &[f64],
) -> Result<ClipPlan, String> {
    if ![segment.start, segment.end, duration]
        .iter()
        .all(|n| n.is_finite())
        || segment.start < 0.0
        || segment.end <= segment.start
        || segment.end > duration
    {
        return Err("保留区间无效，无法导出".into());
    }
    if mode == ExportMode::Exact {
        return Ok(ClipPlan {
            mode,
            start: segment.start,
            end: segment.end,
        });
    }
    if keyframes
        .iter()
        .any(|n| !n.is_finite() || *n < 0.0 || *n >= duration)
        || keyframes.windows(2).any(|pair| pair[0] >= pair[1])
    {
        return Err("关键帧索引无效".into());
    }
    let start = keyframes
        .iter()
        .copied()
        .rev()
        .find(|time| *time <= segment.start + 0.000001)
        .ok_or("保留区间之前没有可用关键帧，请选择精确／兼容导出")?;
    let end = keyframes
        .iter()
        .copied()
        .find(|time| *time >= segment.end - 0.000001)
        .unwrap_or(duration);
    Ok(ClipPlan { mode, start, end })
}

pub fn write_clip(
    settings: &Settings,
    source: &Path,
    output: &Path,
    plan: ClipPlan,
    info: &media::MediaInfo,
    cancel: &AtomicBool,
) -> Result<(), String> {
    let ffmpeg = media::required(settings, "ffmpeg")?;
    let encode = |audio: &str| {
        let mut command = Command::new(&ffmpeg);
        command
            .args([
                "-nostdin",
                "-v",
                "error",
                "-xerror",
                "-y",
                "-ss",
                &format!("{:.6}", plan.start),
                "-i",
            ])
            .arg(source)
            .args([
                "-t",
                &format!("{:.6}", plan.end - plan.start),
                "-map",
                "0:v:0",
                "-map",
                "0:a?",
                "-sn",
                "-dn",
            ]);
        match plan.mode {
            ExportMode::Fast => {
                command.args(["-c:v", "copy"]);
                if info.video_codec == "hevc" {
                    command.args(["-tag:v", "hvc1"]);
                }
                command.args(["-avoid_negative_ts", "make_zero"]);
            }
            ExportMode::Exact => {
                command.args([
                    "-c:v",
                    "libx264",
                    "-preset",
                    "medium",
                    "-crf",
                    "20",
                    "-pix_fmt",
                    "yuv420p",
                    "-vf",
                    "scale=trunc(iw/2)*2:trunc(ih/2)*2",
                ]);
            }
        }
        command
            .args(["-c:a", audio, "-movflags", "+faststart"])
            .arg(output);
        media::run_command(command, cancel, None).map(|_| ())
    };
    // Keep video packets; normalize uncommon surveillance audio for native playback.
    let audio = if info
        .audio_codec
        .as_deref()
        .is_some_and(|codec| !matches!(codec, "aac" | "mp3" | "alac"))
    {
        "aac"
    } else {
        "copy"
    };
    if let Err(error) = encode(audio) {
        if cancel.load(Ordering::SeqCst) || audio == "aac" {
            return Err(error);
        }
        encode("aac")?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn segment(start: f64, end: f64) -> Segment {
        Segment {
            start,
            end,
            max_confidence: 0.9,
            observations: 4,
        }
    }
    #[test]
    fn fast_export_expands_outward_to_cover_every_requested_frame() {
        let plan = plan_clip(
            ExportMode::Fast,
            &segment(3.3, 5.1),
            8.0,
            &[0.0, 2.0, 4.0, 6.0],
        )
        .unwrap();
        assert_eq!((plan.start, plan.end), (2.0, 6.0));
    }
    #[test]
    fn fast_export_does_not_expand_already_aligned_boundaries() {
        let plan = plan_clip(
            ExportMode::Fast,
            &segment(2.0, 4.0),
            8.0,
            &[0.0, 2.0, 4.0, 6.0],
        )
        .unwrap();
        assert_eq!((plan.start, plan.end), (2.0, 4.0));
    }
    #[test]
    fn fast_export_handles_last_keyframe_and_single_frame_sources() {
        let plan = plan_clip(
            ExportMode::Fast,
            &segment(6.3, 7.9),
            8.0,
            &[0.0, 2.0, 4.0, 6.0],
        )
        .unwrap();
        assert_eq!((plan.start, plan.end), (6.0, 8.0));
        let plan = plan_clip(ExportMode::Fast, &segment(0.0, 0.04), 0.04, &[0.0]).unwrap();
        assert_eq!((plan.start, plan.end), (0.0, 0.04));
    }
    #[test]
    fn exact_export_preserves_requested_boundaries_without_keyframe_index() {
        let plan = plan_clip(ExportMode::Exact, &segment(3.3, 5.1), 8.0, &[]).unwrap();
        assert_eq!((plan.start, plan.end), (3.3, 5.1));
    }
    #[test]
    fn missing_or_invalid_keyframes_cannot_shorten_fast_export() {
        for frames in [vec![], vec![4.0, 6.0], vec![2.0, 0.0], vec![f64::NAN]] {
            assert!(plan_clip(ExportMode::Fast, &segment(3.3, 5.1), 8.0, &frames).is_err());
        }
        assert!(plan_clip(ExportMode::Fast, &segment(3.3, 9.0), 8.0, &[0.0]).is_err());
    }
}
