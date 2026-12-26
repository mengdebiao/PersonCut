use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
pub enum ExportMode {
    #[default]
    Fast,
    Exact,
}
impl ExportMode {
    pub fn directory(self) -> &'static str {
        match self {
            Self::Fast => "fast",
            Self::Exact => "exact",
        }
    }
}
fn legacy_export_mode() -> ExportMode {
    ExportMode::Exact
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Settings {
    pub source_dir: String,
    pub output_dir: String,
    pub sample_fps: f64,
    pub confidence: f64,
    pub pre_roll: f64,
    pub post_roll: f64,
    pub merge_gap: f64,
    pub stable_seconds: u64,
    pub watch_enabled: bool,
    pub watch_interval_seconds: u64,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    #[serde(default)]
    pub export_mode: ExportMode,
    #[serde(default = "default_analysis_workers")]
    pub analysis_workers: u8,
}
fn default_analysis_workers() -> u8 {
    2
}
impl Default for Settings {
    fn default() -> Self {
        Self {
            source_dir: String::new(),
            output_dir: String::new(),
            sample_fps: 2.0,
            confidence: 0.35,
            pre_roll: 5.0,
            post_roll: 10.0,
            merge_gap: 3.0,
            stable_seconds: 120,
            watch_enabled: false,
            watch_interval_seconds: 30,
            ffmpeg_path: None,
            ffprobe_path: None,
            export_mode: ExportMode::Fast,
            analysis_workers: default_analysis_workers(),
        }
    }
}
impl Settings {
    pub fn validate(&self) -> Result<(), String> {
        if !(1..=2).contains(&self.analysis_workers) {
            return Err("同时分析的录像数量应为 1 或 2".into());
        }
        if !self.sample_fps.is_finite() || !(0.1..=30.0).contains(&self.sample_fps) {
            return Err("采样帧率应为 0.1–30".into());
        }
        if !self.confidence.is_finite() || !(0.0..=1.0).contains(&self.confidence) {
            return Err("检测置信度应为 0–1".into());
        }
        for value in [self.pre_roll, self.post_roll, self.merge_gap] {
            if !value.is_finite() || !(0.0..=600.0).contains(&value) {
                return Err("前后保留时长和合并间隔应为 0–600 秒".into());
            }
        }
        if self.stable_seconds > 86400 || !(5..=3600).contains(&self.watch_interval_seconds) {
            return Err("文件稳定时间不能超过一天；扫描间隔应为 5–3600 秒".into());
        }
        if self.source_dir.is_empty() && self.output_dir.is_empty() {
            return Ok(());
        }
        crate::scanner::validate_roots(
            std::path::Path::new(&self.source_dir),
            std::path::Path::new(&self.output_dir),
        )?;
        Ok(())
    }
    pub fn detection_changed(&self, other: &Self) -> bool {
        self.sample_fps != other.sample_fps
            || self.confidence != other.confidence
            || self.pre_roll != other.pre_roll
            || self.post_roll != other.post_roll
            || self.merge_gap != other.merge_gap
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum JobStatus {
    Queued,
    Analyzing,
    Ready,
    Empty,
    Exporting,
    Exported,
    Failed,
    Quarantined,
    Trashed,
    Deleted,
    RemovalPending,
}
impl JobStatus {
    pub fn source_available(self) -> bool {
        !matches!(
            self,
            Self::Quarantined | Self::Trashed | Self::Deleted | Self::RemovalPending
        )
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum RemovalMode {
    Trash,
    Permanent,
}
impl RemovalMode {
    pub fn confirmation(self) -> &'static str {
        match self {
            Self::Trash => "移入回收站",
            Self::Permanent => "永久删除",
        }
    }
    pub fn status(self) -> JobStatus {
        match self {
            Self::Trash => JobStatus::Trashed,
            Self::Permanent => JobStatus::Deleted,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalTarget {
    pub file_id: String,
    pub fingerprint: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalRecord {
    pub path: String,
    pub mode: RemovalMode,
    pub previous_status: JobStatus,
    pub completed_at: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalFailure {
    pub file_id: String,
    pub message: String,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemovalResult {
    pub snapshot: Snapshot,
    pub removed_ids: Vec<String>,
    pub failures: Vec<RemovalFailure>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub start: f64,
    pub end: f64,
    pub max_confidence: f64,
    pub observations: u64,
}
impl From<crate::intervals::PlannedSegment> for Segment {
    fn from(value: crate::intervals::PlannedSegment) -> Self {
        Self {
            start: value.start,
            end: value.end,
            max_confidence: value.max_confidence,
            observations: value.observations,
        }
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OutputClip {
    pub path: String,
    pub start: f64,
    pub end: f64,
    pub size: u64,
    pub duration: f64,
    pub verified: bool,
    #[serde(default = "legacy_export_mode")]
    pub export_mode: ExportMode,
    #[serde(default)]
    pub source_start: Option<f64>,
    #[serde(default)]
    pub source_end: Option<f64>,
}
impl OutputClip {
    pub fn source_interval(&self) -> (f64, f64) {
        (
            self.source_start.unwrap_or(self.start),
            self.source_end.unwrap_or(self.end),
        )
    }
    pub fn covers(&self, segment: &Segment, duration: f64) -> bool {
        let (start, end) = self.source_interval();
        [self.start, self.end, start, end, self.duration, duration]
            .iter()
            .all(|n| n.is_finite())
            && self.start == segment.start
            && self.end == segment.end
            && start >= 0.0
            && start <= segment.start + 0.000001
            && end >= segment.end - 0.000001
            && end <= duration + 0.000001
            && end > start
            && self.duration > 0.0
            && (self.export_mode == ExportMode::Fast || (start == self.start && end == self.end))
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FileJob {
    pub id: String,
    pub path: String,
    pub relative_path: String,
    pub name: String,
    pub size: u64,
    pub modified_at: String,
    pub status: JobStatus,
    pub duration: Option<f64>,
    pub fps: Option<f64>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub segments: Vec<Segment>,
    pub analyzed_frames: u64,
    pub total_frames: u64,
    pub analysis_seconds: f64,
    pub processed_at: Option<String>,
    pub error: Option<String>,
    pub outputs: Vec<OutputClip>,
    #[serde(default)]
    pub previous_outputs: Vec<OutputClip>,
    pub fingerprint: String,
}
impl FileJob {
    pub fn reset(&mut self) {
        self.status = JobStatus::Queued;
        self.segments.clear();
        self.outputs.clear();
        self.previous_outputs.clear();
        self.analyzed_frames = 0;
        self.analysis_seconds = 0.0;
        self.processed_at = None;
        self.error = None;
    }
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Activity {
    pub id: String,
    pub at: String,
    pub level: String,
    pub message: String,
    pub file_id: Option<String>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemInfo {
    pub platform: String,
    pub architecture: String,
    pub ffmpeg_available: bool,
    pub ffprobe_available: bool,
    pub detector_available: bool,
    pub ffmpeg_path: Option<String>,
    pub ffprobe_path: Option<String>,
    pub detector_path: Option<String>,
    pub app_data_dir: String,
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Stats {
    pub total_bytes: u64,
    pub total_duration: f64,
    pub keep_duration: f64,
    pub analyzed_files: usize,
    pub exported_files: usize,
    pub exported_bytes: u64,
    pub quarantined_bytes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Snapshot {
    pub settings: Settings,
    pub files: Vec<FileJob>,
    pub activity: Vec<Activity>,
    pub running: bool,
    pub scanning: bool,
    pub scan_progress: f64,
    pub last_scan_at: Option<String>,
    pub system: SystemInfo,
    pub stats: Stats,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuarantineRecord {
    pub original_path: String,
    pub quarantine_path: String,
    pub previous_status: JobStatus,
}
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    #[serde(default)]
    pub version: u32,
    #[serde(default)]
    pub settings: Settings,
    #[serde(default)]
    pub files: Vec<FileJob>,
    #[serde(default)]
    pub activity: Vec<Activity>,
    #[serde(default)]
    pub last_scan_at: Option<String>,
    #[serde(default)]
    pub quarantine: BTreeMap<String, QuarantineRecord>,
    #[serde(default)]
    pub removals: BTreeMap<String, RemovalRecord>,
}
pub fn now() -> String {
    chrono::Utc::now().to_rfc3339()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn legacy_settings_enable_two_analysis_workers_and_invalid_limits_fail() {
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value.as_object_mut().unwrap().remove("analysisWorkers");
        let legacy: Settings = serde_json::from_value(value.clone()).unwrap();
        assert_eq!(serde_json::to_value(legacy).unwrap()["analysisWorkers"], 2);
        for invalid in [0, 3, 100] {
            value["analysisWorkers"] = invalid.into();
            let settings: Settings = serde_json::from_value(value.clone()).unwrap();
            assert!(settings.validate().is_err());
        }
    }
    #[test]
    fn existing_settings_without_export_mode_select_fast_export() {
        let mut legacy = serde_json::to_value(Settings::default()).unwrap();
        legacy.as_object_mut().unwrap().remove("exportMode");
        let restored: Settings = serde_json::from_value(legacy).unwrap();
        assert_eq!(
            serde_json::to_value(restored).unwrap()["exportMode"],
            "fast"
        );
    }
    #[test]
    fn explicit_exact_export_survives_settings_round_trip() {
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value["exportMode"] = "exact".into();
        let restored: Settings = serde_json::from_value(value).unwrap();
        assert_eq!(
            serde_json::to_value(restored).unwrap()["exportMode"],
            "exact"
        );
    }
    #[test]
    fn unknown_export_mode_is_rejected_instead_of_silently_transcoding() {
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value["exportMode"] = "unknown".into();
        assert!(serde_json::from_value::<Settings>(value).is_err());
    }
    #[test]
    fn invalid_sampling_and_nonfinite_values_are_rejected() {
        let mut settings = Settings::default();
        settings.sample_fps = 0.0;
        assert!(settings.validate().is_err());
        settings.sample_fps = 2.0;
        settings.confidence = f64::NAN;
        assert!(settings.validate().is_err());
        settings.confidence = 0.35;
        settings.post_roll = -1.0;
        assert!(settings.validate().is_err());
    }
}
