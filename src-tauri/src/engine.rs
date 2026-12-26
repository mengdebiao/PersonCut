use crate::models::*;
#[cfg(test)]
#[path = "removal_tests.rs"]
mod removal_tests;
use crate::{
    export, intervals, media, scanner,
    store::{Store, atomic_json, immutable_json, path_present},
};
use std::{
    collections::VecDeque,
    fs,
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

pub fn quarantine_guard(job: &FileJob, confirmation: &str) -> Result<(), String> {
    if job.processed_at.is_none()
        || job.analyzed_frames == 0
        || job
            .duration
            .is_none_or(|duration| !duration.is_finite() || duration <= 0.0)
    {
        return Err("原片尚未完成有效分析，不能移入隔离区".into());
    }
    if job.status == JobStatus::Empty {
        if !job.segments.is_empty() || !job.outputs.is_empty() {
            return Err("无人结果包含不一致的片段数据，请重新分析".into());
        }
        if confirmation != "移入隔离区" {
            return Err("无人结果仍可能漏检；请输入“移入隔离区”确认已人工复核".into());
        }
        return Ok(());
    }
    if job.status != JobStatus::Exported
        || job.segments.is_empty()
        || job.outputs.len() != job.segments.len()
        || job
            .outputs
            .iter()
            .zip(&job.segments)
            .any(|(clip, segment)| {
                !clip.verified || !clip.covers(segment, job.duration.unwrap_or(0.0))
            })
    {
        return Err("只有已完成分析且所有保留片段已验证导出的原片才可隔离".into());
    }
    Ok(())
}

struct State {
    store: Store,
    manifest: Manifest,
    scanning: bool,
    scan_progress: f64,
}
type Listener = Arc<dyn Fn(Snapshot) + Send + Sync>;
pub struct Engine {
    state: Mutex<State>,
    busy: AtomicBool,
    cancel: AtomicBool,
    shutdown: AtomicBool,
    watch_paused: AtomicBool,
    detector: PathBuf,
    listener: Mutex<Option<Listener>>,
}
impl Engine {
    pub fn new(data_dir: &Path, detector: Option<PathBuf>) -> Result<Arc<Self>, String> {
        let (store, manifest) = Store::open(data_dir)?;
        let detector = detector.unwrap_or_else(|| {
            PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("resources/personcut-detector")
        });
        Ok(Arc::new(Self {
            state: Mutex::new(State {
                store,
                manifest,
                scanning: false,
                scan_progress: 0.0,
            }),
            busy: AtomicBool::new(false),
            cancel: AtomicBool::new(false),
            shutdown: AtomicBool::new(false),
            watch_paused: AtomicBool::new(false),
            detector,
            listener: Mutex::new(None),
        }))
    }
    pub fn set_listener(&self, listener: Listener) {
        if let Ok(mut target) = self.listener.lock() {
            *target = Some(listener);
        }
    }
    fn state(&self) -> Result<std::sync::MutexGuard<'_, State>, String> {
        self.state
            .lock()
            .map_err(|_| "任务状态锁失效，请重新启动应用".into())
    }
    fn snapshot_from(&self, state: &State) -> Snapshot {
        let manifest = &state.manifest;
        let mut stats = Stats::default();
        for file in &manifest.files {
            stats.total_bytes += file.size;
            stats.total_duration += file.duration.unwrap_or(0.0);
            stats.keep_duration += file.segments.iter().map(|s| s.end - s.start).sum::<f64>();
            if matches!(
                file.status,
                JobStatus::Ready
                    | JobStatus::Empty
                    | JobStatus::Exported
                    | JobStatus::Quarantined
                    | JobStatus::Trashed
                    | JobStatus::Deleted
                    | JobStatus::RemovalPending
            ) {
                stats.analyzed_files += 1;
            }
            if !file.outputs.is_empty() && file.outputs.iter().all(|o| o.verified) {
                stats.exported_files += 1;
            }
            stats.exported_bytes += file.outputs.iter().map(|o| o.size).sum::<u64>();
            if file.status == JobStatus::Quarantined {
                stats.quarantined_bytes += file.size;
            }
        }
        let ffmpeg = media::resolve_program(&manifest.settings.ffmpeg_path, "ffmpeg");
        let ffprobe = media::resolve_program(&manifest.settings.ffprobe_path, "ffprobe");
        Snapshot {
            settings: manifest.settings.clone(),
            files: manifest.files.clone(),
            activity: manifest.activity.clone(),
            running: self.busy.load(Ordering::SeqCst) && !state.scanning,
            scanning: state.scanning,
            scan_progress: state.scan_progress,
            last_scan_at: manifest.last_scan_at.clone(),
            stats,
            system: SystemInfo {
                platform: std::env::consts::OS.into(),
                architecture: std::env::consts::ARCH.into(),
                ffmpeg_available: ffmpeg.is_some(),
                ffprobe_available: ffprobe.is_some(),
                detector_available: self.detector.is_file(),
                ffmpeg_path: ffmpeg.map(|p| p.to_string_lossy().into_owned()),
                ffprobe_path: ffprobe.map(|p| p.to_string_lossy().into_owned()),
                detector_path: self
                    .detector
                    .is_file()
                    .then(|| self.detector.to_string_lossy().into_owned()),
                app_data_dir: state.store.dir.to_string_lossy().into_owned(),
            },
        }
    }
    pub fn snapshot(&self) -> Result<Snapshot, String> {
        let state = self.state()?;
        Ok(self.snapshot_from(&state))
    }
    fn mutate(
        &self,
        change: impl FnOnce(&mut Manifest) -> Result<(), String>,
    ) -> Result<(), String> {
        {
            let mut state = self.state()?;
            let mut candidate = state.manifest.clone();
            change(&mut candidate)?;
            state.store.save(&candidate)?;
            state.manifest = candidate;
        }
        self.emit();
        Ok(())
    }
    fn emit(&self) {
        if let Ok(listener) = self.listener.lock() {
            if let Some(listener) = &*listener {
                // Read after acquiring the listener lock: parallel progress saves
                // must never deliver an older snapshot after a newer one.
                if let Ok(snapshot) = self.snapshot() {
                    listener(snapshot);
                }
            }
        }
    }
    fn log(
        manifest: &mut Manifest,
        level: &str,
        message: impl Into<String>,
        file_id: Option<String>,
    ) {
        manifest.activity.push(Activity {
            id: uuid::Uuid::new_v4().to_string(),
            at: now(),
            level: level.into(),
            message: message.into(),
            file_id,
        });
        if manifest.activity.len() > 300 {
            manifest.activity.drain(..manifest.activity.len() - 300);
        }
    }
    fn claim(&self) -> Result<(), String> {
        if self.shutdown.load(Ordering::SeqCst) {
            return Err("应用正在退出，不能启动新任务".into());
        }
        self.busy
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .map_err(|_| "已有任务运行，请先暂停并等待结束")?;
        self.cancel.store(false, Ordering::SeqCst);
        // Shutdown can begin between the first check and claiming the worker.
        if self.shutdown.load(Ordering::SeqCst) {
            self.cancel.store(true, Ordering::SeqCst);
            self.busy.store(false, Ordering::SeqCst);
            return Err("应用正在退出，不能启动新任务".into());
        }
        Ok(())
    }
    fn finish(&self) {
        self.busy.store(false, Ordering::SeqCst);
        self.emit();
    }
    pub fn wait_idle(&self) {
        while self.busy.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(100));
        }
    }
    pub fn shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
        self.cancel.store(true, Ordering::SeqCst);
        self.wait_idle();
    }
    pub fn pause(&self) -> Result<Snapshot, String> {
        self.watch_paused.store(true, Ordering::SeqCst);
        self.cancel.store(true, Ordering::SeqCst);
        self.mutate(|m| {
            Self::log(
                m,
                "warning",
                "已请求暂停，正在结束所有运行中的媒体进程；未完成的文件下次从头分析",
                None,
            );
            Ok(())
        })?;
        self.snapshot()
    }
    pub fn update_settings(&self, mut settings: Settings) -> Result<Snapshot, String> {
        self.claim()?;
        let result: Result<(), String> = (|| {
            settings.validate()?;
            if !settings.source_dir.is_empty() {
                let (source, output) = scanner::validate_roots(
                    Path::new(&settings.source_dir),
                    Path::new(&settings.output_dir),
                )?;
                settings.source_dir = source.to_string_lossy().into_owned();
                settings.output_dir = output.to_string_lossy().into_owned();
            }
            self.mutate(|m| {
                let roots_changed = m.settings.source_dir != settings.source_dir
                    || m.settings.output_dir != settings.output_dir;
                if roots_changed && !m.quarantine.is_empty() {
                    return Err("更改目录前请先恢复隔离区中的原片".into());
                }
                if roots_changed && m.removals.values().any(|r| r.completed_at.is_none()) {
                    return Err("更改目录前请先核查未确认的原片删除结果".into());
                }
                if roots_changed {
                    m.files.clear();
                    m.removals.clear();
                } else if m.settings.detection_changed(&settings) {
                    for file in &mut m.files {
                        if file.status.source_available() {
                            file.reset();
                        }
                    }
                    Self::log(
                        m,
                        "warning",
                        "检测参数已更改，现有非隔离文件需重新分析",
                        None,
                    );
                } else if m.settings.export_mode != settings.export_mode {
                    for file in &mut m.files {
                        if file.status.source_available() {
                            file.previous_outputs =
                                merge_output_records(&file.previous_outputs, &file.outputs);
                            file.outputs.clear();
                            if file.status == JobStatus::Exported
                                || (file.status == JobStatus::Failed
                                    && file.processed_at.is_some()
                                    && file.analyzed_frames > 0
                                    && !file.segments.is_empty())
                            {
                                file.status = JobStatus::Ready;
                                file.error = None;
                            }
                        }
                    }
                    Self::log(
                        m,
                        "info",
                        "导出模式已更改，分析结果和已有片段文件保留",
                        None,
                    );
                }
                if m.settings.watch_enabled != settings.watch_enabled {
                    self.watch_paused.store(false, Ordering::SeqCst);
                }
                m.settings = settings;
                Self::log(m, "info", "设置已保存", None);
                Ok(())
            })?;
            Ok(())
        })();
        self.finish();
        result?;
        self.snapshot()
    }
    pub fn scan_source(&self) -> Result<Snapshot, String> {
        self.claim()?;
        let result: Result<(), String> = (|| {
            let settings = self.snapshot()?.settings;
            scanner::validate_roots(
                Path::new(&settings.source_dir),
                Path::new(&settings.output_dir),
            )?;
            {
                let mut state = self.state()?;
                state.scanning = true;
                state.scan_progress = 0.0;
            }
            self.emit();
            let jobs = scanner::scan_cancellable(
                Path::new(&settings.source_dir),
                settings.stable_seconds,
                &self.cancel,
                |count| {
                    if count % 100 == 0 {
                        if let Ok(mut state) = self.state() {
                            state.scan_progress = count as f64 / (count + 100) as f64;
                        }
                    }
                },
            )?;
            self.mutate(|m| {
                let mut added = 0;
                for found in jobs {
                    if let Some(old) = m
                        .files
                        .iter_mut()
                        .find(|old| old.path == found.path && old.status.source_available())
                    {
                        if old.fingerprint != found.fingerprint {
                            let id = old.id.clone();
                            *old = found;
                            old.id = id;
                        }
                    } else if let Some(index) = m.files.iter().position(|old| {
                        old.path == found.path
                            && old.fingerprint == found.fingerprint
                            && matches!(old.status, JobStatus::Trashed | JobStatus::RemovalPending)
                            && m.removals.contains_key(&old.id)
                    }) {
                        let id = m.files[index].id.clone();
                        let record = m.removals.remove(&id).ok_or("缺少删除记录")?;
                        m.files[index].status = record.previous_status;
                        m.files[index].error = None;
                        m.quarantine.remove(&id);
                        Self::log(
                            m,
                            "success",
                            format!("扫描确认原片已回到原目录：{}", found.name),
                            Some(id),
                        );
                    } else {
                        m.files.push(found);
                        added += 1;
                    }
                }
                m.files
                    .sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
                m.last_scan_at = Some(now());
                Self::log(
                    m,
                    "success",
                    format!("扫描完成，新增 {added} 个稳定视频"),
                    None,
                );
                Ok(())
            })
        })();
        {
            let mut state = self.state()?;
            state.scanning = false;
            state.scan_progress = if result.is_ok() { 1.0 } else { 0.0 };
        }
        if let Err(error) = &result {
            let _ = self.mutate(|m| {
                Self::log(m, "error", error.clone(), None);
                Ok(())
            });
        }
        self.finish();
        result?;
        self.snapshot()
    }
    fn selected(
        &self,
        ids: Option<Vec<String>>,
        eligible: impl Fn(JobStatus) -> bool,
    ) -> Result<Vec<String>, String> {
        let state = self.state()?;
        if let Some(ids) = &ids {
            for id in ids {
                if !state.manifest.files.iter().any(|f| &f.id == id) {
                    return Err(format!("找不到文件任务：{id}"));
                }
            }
        }
        Ok(state
            .manifest
            .files
            .iter()
            .filter(|f| eligible(f.status) && ids.as_ref().is_none_or(|ids| ids.contains(&f.id)))
            .map(|f| f.id.clone())
            .collect())
    }
    pub fn start_analysis(self: &Arc<Self>, ids: Option<Vec<String>>) -> Result<Snapshot, String> {
        let ids = self.selected(ids, |s| matches!(s, JobStatus::Queued | JobStatus::Failed))?;
        let settings = self.snapshot()?.settings;
        media::required(&settings, "ffmpeg")?;
        media::required(&settings, "ffprobe")?;
        if !self.detector.is_file() {
            return Err("未找到 Apple Vision 检测助手，请重新安装完整 PersonCut 应用".into());
        }
        self.watch_paused.store(false, Ordering::SeqCst);
        self.start_worker(ids, false)
    }
    pub fn export_files(self: &Arc<Self>, ids: Vec<String>) -> Result<Snapshot, String> {
        let selected = self.selected(Some(ids.clone()), |s| {
            matches!(s, JobStatus::Ready | JobStatus::Exported)
        })?;
        if selected.len() != ids.len() {
            return Err("请选择已分析且含保留片段的文件进行导出".into());
        }
        self.start_worker(selected, true)
    }
    fn start_worker(self: &Arc<Self>, ids: Vec<String>, export: bool) -> Result<Snapshot, String> {
        let workers = if export {
            1
        } else {
            usize::from(self.snapshot()?.settings.analysis_workers)
                .min(thread::available_parallelism().map_or(1, usize::from))
        }
        .min(ids.len());
        self.claim()?;
        let engine = self.clone();
        thread::spawn(move || {
            let queue = Mutex::new(VecDeque::from(ids));
            thread::scope(|scope| {
                for _ in 0..workers {
                    let engine = &engine;
                    let queue = &queue;
                    scope.spawn(move || {
                        loop {
                            if engine.cancel.load(Ordering::SeqCst) {
                                break;
                            }
                            let id = queue.lock().ok().and_then(|mut queue| queue.pop_front());
                            let Some(id) = id else { break };
                            engine.process_job(&id, export, workers);
                        }
                    });
                }
            });
            engine.finish();
        });
        self.snapshot()
    }
    fn process_job(&self, id: &str, export: bool, workers: usize) {
        let result = if export {
            self.export_one(id)
        } else {
            self.analyze_one(id, workers)
        };
        if let Err(error) = result {
            let paused = self.cancel.load(Ordering::SeqCst);
            let _ = self.mutate(|m| {
                if let Some(file) = m.files.iter_mut().find(|f| f.id == id) {
                    file.status = if paused {
                        if export {
                            JobStatus::Ready
                        } else {
                            JobStatus::Queued
                        }
                    } else {
                        JobStatus::Failed
                    };
                    file.error = Some(error.clone());
                }
                Self::log(
                    m,
                    if paused { "warning" } else { "error" },
                    error,
                    Some(id.into()),
                );
                Ok(())
            });
        }
    }
    pub fn retry_file(&self, id: &str) -> Result<Snapshot, String> {
        self.claim()?;
        let result = self.mutate(|m| {
            let job = m
                .files
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or("找不到文件任务")?;
            if !job.status.source_available() {
                return Err("原片已隔离、删除或删除结果待核查，不能重新分析；从隔离区或系统回收站恢复后请重新扫描".into());
            }
            scanner::assert_fingerprint(job)?;
            job.reset();
            Ok(())
        });
        self.finish();
        result?;
        self.snapshot()
    }
    fn job_settings(&self, id: &str) -> Result<(FileJob, Settings), String> {
        let state = self.state()?;
        let job = state
            .manifest
            .files
            .iter()
            .find(|f| f.id == id)
            .ok_or("找不到文件任务")?
            .clone();
        let settings = state.manifest.settings.clone();
        settings.validate()?;
        let (source, _) = scanner::validate_roots(
            Path::new(&settings.source_dir),
            Path::new(&settings.output_dir),
        )?;
        if !Path::new(&job.path).starts_with(&source) {
            return Err("原片不属于当前原片目录".into());
        }
        Ok((job, settings))
    }
    fn analyze_one(&self, id: &str, workers: usize) -> Result<(), String> {
        let (job, settings) = self.job_settings(id)?;
        scanner::assert_fingerprint(&job)?;
        self.mutate(|m| {
            let file = m
                .files
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or("找不到任务")?;
            file.reset();
            file.status = JobStatus::Analyzing;
            Self::log(m, "info", format!("开始分析 {}", job.name), Some(id.into()));
            Ok(())
        })?;
        let info = media::probe(&settings, Path::new(&job.path), &self.cancel)?;
        self.mutate(|m| {
            let f = m
                .files
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or("找不到任务")?;
            f.duration = Some(info.duration);
            f.fps = Some(info.fps);
            f.width = Some(info.width);
            f.height = Some(info.height);
            f.total_frames = (info.duration * settings.sample_fps).ceil() as u64;
            Ok(())
        })?;
        let started = Instant::now();
        let mut last_save = Instant::now();
        let mut segments = Vec::new();
        let count = media::analyze(
            &settings,
            Path::new(&job.path),
            &self.detector,
            &info,
            &self.cancel,
            (thread::available_parallelism().map_or(1, usize::from) / workers.max(1)).clamp(1, 8),
            |detection| {
                let confidence = detection
                    .boxes
                    .iter()
                    .map(|b| b.confidence)
                    .fold(0.0_f64, f64::max);
                if confidence >= settings.confidence && !detection.boxes.is_empty() {
                    intervals::push_sample_hit(
                        &mut segments,
                        detection.time.min(info.duration),
                        confidence,
                        info.duration,
                        settings.pre_roll,
                        settings.post_roll,
                        settings.merge_gap,
                        1.0 / settings.sample_fps,
                    );
                }
                if last_save.elapsed() >= Duration::from_millis(500) {
                    self.mutate(|m| {
                        let f = m
                            .files
                            .iter_mut()
                            .find(|f| f.id == id)
                            .ok_or("找不到任务")?;
                        f.analyzed_frames = detection.frame + 1;
                        f.analysis_seconds = started.elapsed().as_secs_f64();
                        f.segments = segments.iter().cloned().map(Into::into).collect();
                        Ok(())
                    })?;
                    last_save = Instant::now();
                }
                Ok(())
            },
        )?;
        scanner::assert_fingerprint(&job)?;
        self.mutate(|m| {
            let f = m
                .files
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or("找不到任务")?;
            f.segments = segments.into_iter().map(Into::into).collect();
            f.analyzed_frames = count;
            f.analysis_seconds = started.elapsed().as_secs_f64();
            f.processed_at = Some(now());
            f.status = if f.segments.is_empty() {
                JobStatus::Empty
            } else {
                JobStatus::Ready
            };
            f.error = None;
            Self::log(
                m,
                "success",
                format!("分析完成：{}，{count} 个采样帧", job.name),
                Some(id.into()),
            );
            Ok(())
        })
    }
    fn export_one(&self, id: &str) -> Result<(), String> {
        let (job, settings) = self.job_settings(id)?;
        scanner::assert_fingerprint(&job)?;
        if job.segments.is_empty() {
            return Err("该文件没有保留片段".into());
        }
        let source_info = media::probe(&settings, Path::new(&job.path), &self.cancel)?;
        let duration = job.duration.ok_or("原片没有已分析时长，请重新分析")?;
        if (source_info.duration - duration).abs() > 0.25 {
            return Err("原片时长与分析结果不一致，请重新分析".into());
        }
        let keyframes = if settings.export_mode == ExportMode::Fast {
            media::keyframe_times(&settings, Path::new(&job.path), &source_info, &self.cancel)?
        } else {
            Vec::new()
        };
        let (_, output) = scanner::validate_roots(
            Path::new(&settings.source_dir),
            Path::new(&settings.output_dir),
        )?;
        let metadata_directory = export_metadata_directory(&output, &job)?;
        let directory = output;
        self.mutate(|m| {
            let f = m
                .files
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or("找不到任务")?;
            f.status = JobStatus::Exporting;
            f.error = None;
            f.previous_outputs = merge_output_records(&f.previous_outputs, &f.outputs);
            Ok(())
        })?;
        let mut clips = Vec::new();
        let mut created_output = false;
        for (index, segment) in job.segments.iter().enumerate() {
            if self.cancel.load(Ordering::SeqCst) {
                return Err("处理已暂停".into());
            }
            let plan = export::plan_clip(settings.export_mode, segment, duration, &keyframes)?;
            let final_path = export_path(&directory, &job, index, plan)?;
            if let Some(old) = registered_clip(&job, &final_path, segment)? {
                if old.export_mode != plan.mode
                    || old.source_interval() != (plan.start, plan.end)
                    || !old.covers(segment, duration)
                {
                    return Err("已有片段与本次导出边界不一致，文件已保留".into());
                }
                let info = media::validate_clip(
                    &settings,
                    &final_path,
                    plan.end - plan.start,
                    &self.cancel,
                )?;
                let mut clip = old;
                clip.size = fs::metadata(&final_path).map_err(|e| e.to_string())?.len();
                clip.duration = info.duration;
                clip.verified = true;
                clips.push(clip);
                self.mutate(|m| {
                    let f = m
                        .files
                        .iter_mut()
                        .find(|f| f.id == id)
                        .ok_or("找不到任务")?;
                    f.outputs = merge_output_records(&job.outputs, &clips);
                    Ok(())
                })?;
                continue;
            }
            let temporary = tempfile::Builder::new()
                .prefix(".personcut-")
                .suffix(".partial.mp4")
                .tempfile_in(&directory)
                .map_err(|e| format!("无法创建输出临时文件：{e}"))?;
            export::write_clip(
                &settings,
                Path::new(&job.path),
                temporary.path(),
                plan,
                &source_info,
                &self.cancel,
            )?;
            let info = media::validate_clip(
                &settings,
                temporary.path(),
                plan.end - plan.start,
                &self.cancel,
            )?;
            scanner::assert_fingerprint(&job)?;
            scanner::reject_symlinks(&directory)?;
            temporary
                .as_file()
                .sync_all()
                .map_err(|e| format!("无法同步导出文件：{e}"))?;
            let pending = OutputClip {
                path: final_path.to_string_lossy().into_owned(),
                start: segment.start,
                end: segment.end,
                size: temporary
                    .as_file()
                    .metadata()
                    .map_err(|e| format!("无法读取导出大小：{e}"))?
                    .len(),
                duration: info.duration,
                verified: false,
                export_mode: plan.mode,
                source_start: Some(plan.start),
                source_end: Some(plan.end),
            };
            self.mutate(|m| {
                let f = m
                    .files
                    .iter_mut()
                    .find(|f| f.id == id)
                    .ok_or("找不到任务")?;
                record_output(&mut f.outputs, pending);
                Ok(())
            })?;
            temporary
                .persist_noclobber(&final_path)
                .map_err(|e| format!("导出文件已存在或无法提交，程序不会覆盖：{e}"))?;
            created_output = true;
            sync_directory(&directory)?;
            clips.push(OutputClip {
                path: final_path.to_string_lossy().into_owned(),
                start: segment.start,
                end: segment.end,
                size: fs::metadata(&final_path).map_err(|e| e.to_string())?.len(),
                duration: info.duration,
                verified: true,
                export_mode: plan.mode,
                source_start: Some(plan.start),
                source_end: Some(plan.end),
            });
            self.mutate(|m| {
                m.files
                    .iter_mut()
                    .find(|f| f.id == id)
                    .ok_or("找不到任务")?
                    .outputs = merge_output_records(&job.outputs, &clips);
                Ok(())
            })?;
        }
        scanner::assert_fingerprint(&job)?;
        if created_output || job.status != JobStatus::Exported {
            let sidecar = metadata_directory.join(format!(
                "{}-{}.json",
                settings.export_mode.directory(),
                uuid::Uuid::new_v4()
            ));
            immutable_json(
                &sidecar,
                &serde_json::json!({ "version": 3, "fileId": job.id, "sourcePath": job.path, "sourceModifiedAt": job.modified_at, "sourceFingerprint": job.fingerprint, "sourceDuration": job.duration, "sampleFps": settings.sample_fps, "exportMode": settings.export_mode, "segments": job.segments, "outputs": clips, "exportedAt": now() }),
            )?;
        }
        self.mutate(|m| {
            let f = m
                .files
                .iter_mut()
                .find(|f| f.id == id)
                .ok_or("找不到任务")?;
            f.outputs = clips;
            f.status = JobStatus::Exported;
            f.error = None;
            Self::log(
                m,
                "success",
                format!("保留片段已验证导出：{}", job.name),
                Some(id.into()),
            );
            Ok(())
        })
    }
    pub fn quarantine_files(
        &self,
        ids: Vec<String>,
        confirmation: &str,
    ) -> Result<Snapshot, String> {
        self.claim()?;
        let result: Result<(), String> = (|| {
            for id in ids {
                let (job, settings) = self.job_settings(&id)?;
                quarantine_guard(&job, confirmation)?;
                scanner::assert_fingerprint(&job)?;
                let (source, output) = scanner::validate_roots(
                    Path::new(&settings.source_dir),
                    Path::new(&settings.output_dir),
                )?;
                for (segment, clip) in job.segments.iter().zip(&job.outputs) {
                    if !Path::new(&clip.path).starts_with(&output)
                        || !clip.covers(segment, job.duration.unwrap_or(0.0))
                    {
                        return Err("导出片段路径或偏移无效，无法隔离".into());
                    }
                    media::validate_clip(
                        &settings,
                        Path::new(&clip.path),
                        clip.source_interval().1 - clip.source_interval().0,
                        &self.cancel,
                    )?;
                }
                let directory = source.join(".personcut-quarantine").join(format!(
                    "{}-{}",
                    job.id,
                    uuid::Uuid::new_v4()
                ));
                let destination = directory.join(&job.name);
                if path_present(&destination).map_err(|e| format!("无法检查隔离目标：{e}"))?
                {
                    return Err("隔离目标已存在，程序不会覆盖".into());
                }
                let record = QuarantineRecord {
                    original_path: job.path.clone(),
                    quarantine_path: destination.to_string_lossy().into_owned(),
                    previous_status: job.status,
                };
                move_to_quarantine_with_sync(
                    &source,
                    &directory,
                    &job,
                    &record,
                    sync_directory,
                    |record| {
                        self.mutate(|m| {
                            m.quarantine.insert(id.clone(), record.clone());
                            Ok(())
                        })
                    },
                )?;
                self.mutate(|m| {
                    m.files
                        .iter_mut()
                        .find(|f| f.id == id)
                        .ok_or("找不到任务")?
                        .status = JobStatus::Quarantined;
                    Self::log(
                        m,
                        "warning",
                        format!("已移入隔离区：{}；隔离不会释放磁盘空间", job.name),
                        Some(id.clone()),
                    );
                    Ok(())
                })?;
            }
            Ok(())
        })();
        self.finish();
        result?;
        self.snapshot()
    }
    pub fn remove_files(
        &self,
        targets: Vec<RemovalTarget>,
        mode: RemovalMode,
        confirmation: &str,
        reviewed_empty: bool,
    ) -> Result<RemovalResult, String> {
        self.remove_files_with(
            targets,
            mode,
            confirmation,
            reviewed_empty,
            crate::removal::remove_original,
        )
    }

    fn remove_files_with(
        &self,
        targets: Vec<RemovalTarget>,
        mode: RemovalMode,
        confirmation: &str,
        reviewed_empty: bool,
        mut remove: impl FnMut(&Path, RemovalMode) -> Result<(), String>,
    ) -> Result<RemovalResult, String> {
        if targets.is_empty() {
            return Err("请明确选择要删除的原片".into());
        }
        if confirmation != mode.confirmation() {
            return Err(format!(
                "请二次确认“{}”；永久删除需要输入完全一致的确认文字",
                mode.confirmation()
            ));
        }
        let mut unique = Vec::<RemovalTarget>::new();
        for target in targets {
            if let Some(prior) = unique.iter().find(|t| t.file_id == target.file_id) {
                if prior.fingerprint != target.fingerprint {
                    return Err("同一原片有不同的确认记录，请重新选择".into());
                }
            } else {
                unique.push(target);
            }
        }
        self.claim()?;
        let result: Result<(Vec<String>, Vec<RemovalFailure>), String> = (|| {
            let mut removed_ids = Vec::new();
            let mut failures = Vec::new();
            for target in unique {
                let result = self.remove_one(&target, mode, reviewed_empty, &mut remove);
                match result {
                    Ok(()) => removed_ids.push(target.file_id),
                    Err(mut message) => {
                        let name = self
                            .job_settings(&target.file_id)
                            .map(|(j, _)| j.name)
                            .unwrap_or_else(|_| target.file_id.clone());
                        if let Err(error) = self.mutate(|m| {
                            if let Some(job) = m.files.iter_mut().find(|j| j.id == target.file_id) {
                                job.error = Some(message.clone());
                            }
                            Self::log(
                                m,
                                "error",
                                format!("{}未完成：{name}；{message}", mode.confirmation()),
                                Some(target.file_id.clone()),
                            );
                            Ok(())
                        }) {
                            message.push_str(&format!("；结果记录失败：{error}"));
                        }
                        failures.push(RemovalFailure {
                            file_id: target.file_id,
                            message,
                        });
                    }
                }
            }
            Ok((removed_ids, failures))
        })();
        self.finish();
        let (removed_ids, failures) = result?;
        Ok(RemovalResult {
            snapshot: self.snapshot()?,
            removed_ids,
            failures,
        })
    }

    fn remove_one(
        &self,
        target: &RemovalTarget,
        mode: RemovalMode,
        reviewed_empty: bool,
        remove: &mut impl FnMut(&Path, RemovalMode) -> Result<(), String>,
    ) -> Result<(), String> {
        if self.cancel.load(Ordering::SeqCst) {
            return Err("处理已暂停，此原片未执行删除".into());
        }
        let (mut job, settings) = self.job_settings(&target.file_id)?;
        let was_quarantined = job.status == JobStatus::Quarantined;
        if job.fingerprint != target.fingerprint {
            return Err("原片记录已变化，请重新复核并打开确认窗口".into());
        }
        if matches!(
            job.status,
            JobStatus::Trashed | JobStatus::Deleted | JobStatus::RemovalPending
        ) {
            return Err("原片已删除或操作结果待核查，程序不会重复删除".into());
        }
        {
            let state = self.state()?;
            if state.manifest.removals.contains_key(&job.id) {
                return Err("存在未核查的删除记录，不能再次删除".into());
            }
            if job.status == JobStatus::Quarantined {
                let record = state
                    .manifest
                    .quarantine
                    .get(&job.id)
                    .ok_or("缺少隔离记录，不能删除")?;
                if record.original_path != job.path {
                    return Err("隔离记录与原片路径不一致".into());
                }
                job.path = record.quarantine_path.clone();
                job.status = record.previous_status;
            }
        }
        if job.status == JobStatus::Empty && !reviewed_empty {
            return Err("未检出人的原片仍可能漏检，请确认已人工复核".into());
        }
        quarantine_guard(&job, "移入隔离区")
            .map_err(|e| e.replace("移入隔离区", "删除原片").replace("隔离", "删除"))?;
        let (source, output) = scanner::validate_roots(
            Path::new(&settings.source_dir),
            Path::new(&settings.output_dir),
        )?;
        let path = Path::new(&job.path);
        scanner::assert_fingerprint(&job)?;
        if !path.starts_with(&source)
            || was_quarantined && !path.starts_with(source.join(".personcut-quarantine"))
            || path.canonicalize().map_err(|e| e.to_string())? != path
        {
            return Err("原片路径不属于当前来源目录，不能删除".into());
        }
        for (segment, clip) in job.segments.iter().zip(&job.outputs) {
            let clip_path = Path::new(&clip.path);
            scanner::reject_symlinks(clip_path)?;
            if !clip_path.starts_with(&output)
                || clip_path.canonicalize().map_err(|e| e.to_string())? != clip_path
                || !clip.covers(segment, job.duration.unwrap_or(0.0))
                || fs::metadata(clip_path).map_err(|e| e.to_string())?.len() != clip.size
            {
                return Err(
                    "导出片段路径、大小或覆盖范围已变化，原片已保留，请重新导出并验证".into(),
                );
            }
            media::validate_clip(
                &settings,
                clip_path,
                clip.source_interval().1 - clip.source_interval().0,
                &self.cancel,
            )?;
        }
        scanner::assert_fingerprint(&job)?;
        if self.cancel.load(Ordering::SeqCst) {
            return Err("处理已暂停，此原片未执行删除".into());
        }
        let record = RemovalRecord {
            path: job.path.clone(),
            mode,
            previous_status: job.status,
            completed_at: None,
        };
        self.mutate(|m| {
            let current = m
                .files
                .iter_mut()
                .find(|j| j.id == target.file_id)
                .ok_or("找不到原片")?;
            current.status = JobStatus::RemovalPending;
            m.removals.insert(target.file_id.clone(), record);
            Ok(())
        })?;
        let mut invoked = false;
        let action = scanner::assert_fingerprint(&job).and_then(|_| {
            if self.cancel.load(Ordering::SeqCst) {
                return Err("处理已暂停，此原片未执行删除".into());
            }
            invoked = true;
            remove(path, mode)
        });
        match action {
            Ok(()) if path_present(path).is_ok_and(|present| !present) => {
                self.mutate(|m| {
                    let current = m.files.iter_mut().find(|j| j.id == target.file_id).ok_or("找不到原片")?;
                    current.status = mode.status(); current.error = None;
                    m.removals.get_mut(&target.file_id).ok_or("缺少删除记录")?.completed_at = Some(now());
                    m.quarantine.remove(&target.file_id);
                    Self::log(m, "warning", format!("{}：{}；{}", if mode == RemovalMode::Trash { "原片已移入系统回收站" } else { "原片已永久删除" }, job.name, if mode == RemovalMode::Trash { "清空前可从系统回收站取回，仍占用空间；导出片段保留" } else { "软件内无法恢复；导出片段保留" }), Some(target.file_id.clone()));
                    Ok(())
                }).map_err(|e| format!("原片操作已执行，但结果记录失败：{e}；请核查原位置和系统回收站，程序不会再次删除"))
            }
            action => {
                let error = action.err().unwrap_or_else(|| "系统报告完成，但原位置仍有文件或无法访问".into());
                if !invoked || scanner::assert_fingerprint(&job).is_ok() {
                    self.mutate(|m| {
                        let current = m.files.iter_mut().find(|j| j.id == target.file_id).ok_or("找不到原片")?;
                        current.status = if m.quarantine.contains_key(&target.file_id) { JobStatus::Quarantined } else { job.status };
                        m.removals.remove(&target.file_id);
                        Ok(())
                    })?;
                    Err(error)
                } else {
                    Err(format!("{error}；操作结果待核查，请检查原位置和系统回收站。程序不会重复删除，也不会自动改为永久删除"))
                }
            }
        }
    }

    pub fn restore_files(&self, ids: Vec<String>) -> Result<Snapshot, String> {
        self.claim()?;
        let result: Result<(), String> = (|| {
            for id in ids {
                let (record, job, settings) = {
                    let state = self.state()?;
                    (
                        state
                            .manifest
                            .quarantine
                            .get(&id)
                            .ok_or("文件未在隔离区")?
                            .clone(),
                        state
                            .manifest
                            .files
                            .iter()
                            .find(|f| f.id == id)
                            .ok_or("找不到任务")?
                            .clone(),
                        state.manifest.settings.clone(),
                    )
                };
                let (source, _) = scanner::validate_roots(
                    Path::new(&settings.source_dir),
                    Path::new(&settings.output_dir),
                )?;
                let original = Path::new(&record.original_path);
                let quarantined = Path::new(&record.quarantine_path);
                if !original.starts_with(&source)
                    || !quarantined.starts_with(source.join(".personcut-quarantine"))
                {
                    return Err("隔离记录路径不属于当前原片目录".into());
                }
                if path_present(original)
                    .map_err(|e| format!("无法检查原片位置，隔离记录已保留：{e}"))?
                {
                    return Err("原路径已有文件，无法恢复；程序不会覆盖现有原片".into());
                }
                scanner::reject_symlinks(quarantined)?;
                if scanner::fingerprint(quarantined)?.2 != job.fingerprint {
                    return Err("隔离原片已变化，无法自动恢复".into());
                }
                let parent = original.parent().ok_or("原片路径无效")?;
                create_safe_directory(&source, parent)?;
                rename_no_replace(quarantined, original)
                    .map_err(|e| format!("无法恢复原片（不会覆盖）：{e}"))?;
                sync_directory(parent)?;
                if let Some(parent) = quarantined.parent() {
                    sync_directory(parent)?;
                }
                self.mutate(|m| {
                    let f = m
                        .files
                        .iter_mut()
                        .find(|f| f.id == id)
                        .ok_or("找不到任务")?;
                    f.status = record.previous_status;
                    f.error = None;
                    m.quarantine.remove(&id);
                    Self::log(
                        m,
                        "success",
                        format!("原片已恢复：{}", job.name),
                        Some(id.clone()),
                    );
                    Ok(())
                })?;
            }
            Ok(())
        })();
        self.finish();
        result?;
        self.snapshot()
    }
    pub fn preview_path(&self, path: &str) -> Result<PathBuf, String> {
        let target = Path::new(path);
        scanner::reject_symlinks(target)?;
        if !target.is_file() {
            return Err("预览路径不是普通文件".into());
        }
        let target = target
            .canonicalize()
            .map_err(|e| format!("文件不可访问：{e}"))?;
        let state = self.state()?;
        let registered = state.manifest.files.iter().any(|f| {
            (f.status.source_available() && Path::new(&f.path) == target)
                || f.outputs.iter().any(|o| Path::new(&o.path) == target)
        }) || state
            .manifest
            .quarantine
            .values()
            .any(|q| Path::new(&q.quarantine_path) == target);
        if !registered {
            return Err("只能预览已登记的原片或导出片段".into());
        }
        Ok(target)
    }
    pub fn reveal_path(&self, path: &str) -> Result<PathBuf, String> {
        let target = Path::new(path);
        scanner::reject_symlinks(target)?;
        let target = target
            .canonicalize()
            .map_err(|e| format!("路径不可访问：{e}"))?;
        if target.is_file() {
            return self.preview_path(path);
        }
        let state = self.state()?;
        let settings = &state.manifest.settings;
        let registered = [
            Path::new(&settings.source_dir),
            Path::new(&settings.output_dir),
            &state.store.dir,
        ]
        .contains(&target.as_path())
            || state
                .manifest
                .files
                .iter()
                .flat_map(|f| {
                    std::iter::once(Path::new(&f.path))
                        .chain(f.outputs.iter().map(|o| Path::new(&o.path)))
                })
                .any(|p| p.parent() == Some(target.as_path()))
            || state
                .manifest
                .quarantine
                .values()
                .any(|q| Path::new(&q.quarantine_path).parent() == Some(target.as_path()));
        if !registered {
            return Err("只能打开已登记的项目目录或文件目录".into());
        }
        Ok(target)
    }
    pub fn start_watch(self: &Arc<Self>) {
        let weak = Arc::downgrade(self);
        thread::spawn(move || {
            let mut last_scan = Instant::now() - Duration::from_secs(3600);
            let mut last_start_error = None;
            loop {
                thread::sleep(Duration::from_secs(1));
                let Some(engine) = weak.upgrade() else {
                    break;
                };
                if engine.shutdown.load(Ordering::SeqCst) {
                    break;
                }
                let Ok(snapshot) = engine.snapshot() else {
                    continue;
                };
                if snapshot.settings.watch_enabled
                    && !engine.watch_paused.load(Ordering::SeqCst)
                    && !engine.busy.load(Ordering::SeqCst)
                    && last_scan.elapsed().as_secs() >= snapshot.settings.watch_interval_seconds
                {
                    last_scan = Instant::now();
                    if let Ok(snapshot) = engine.scan_source() {
                        let ids = snapshot
                            .files
                            .iter()
                            .filter(|f| f.status == JobStatus::Queued)
                            .map(|f| f.id.clone())
                            .collect::<Vec<_>>();
                        if !ids.is_empty() {
                            match engine.start_analysis(Some(ids)) {
                                Ok(_) => last_start_error = None,
                                Err(error) => {
                                    let _ = engine
                                        .record_watch_start_error(&mut last_start_error, error);
                                }
                            }
                        }
                    }
                }
            }
        });
    }
    fn record_watch_start_error(
        &self,
        last_error: &mut Option<String>,
        error: String,
    ) -> Result<(), String> {
        if last_error.as_ref() == Some(&error) {
            return Ok(());
        }
        self.mutate(|m| {
            Self::log(m, "error", format!("自动分析未能启动：{error}"), None);
            Ok(())
        })?;
        *last_error = Some(error);
        Ok(())
    }
}

fn registered_clip(
    job: &FileJob,
    path: &Path,
    segment: &Segment,
) -> Result<Option<OutputClip>, String> {
    if !path_present(path).map_err(|e| format!("无法检查导出目标，文件已保留：{e}"))?
    {
        return Ok(None);
    }
    scanner::reject_symlinks(path)?;
    let clip = job
        .outputs
        .iter()
        .chain(job.previous_outputs.iter())
        .find(|o| {
            o.verified
                && Path::new(&o.path) == path
                && o.start == segment.start
                && o.end == segment.end
        })
        .ok_or("目标文件已存在但没有已验证的提交记录，程序不会覆盖或认领，请检查冲突文件")?;
    if fs::metadata(path)
        .map_err(|e| format!("无法检查已导出文件：{e}"))?
        .len()
        != clip.size
    {
        return Err("已导出文件大小已变化，请检查片段，程序不会覆盖".into());
    }
    Ok(Some(clip.clone()))
}
fn export_metadata_directory(output: &Path, job: &FileJob) -> Result<PathBuf, String> {
    let relative = Path::new(&job.relative_path);
    if relative.is_absolute()
        || relative
            .components()
            .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err("任务相对路径无效".into());
    }
    let parent = output.join(".personcut");
    create_safe_directory(output, &parent)?;
    if job.id.is_empty()
        || Path::new(&job.id).components().count() != 1
        || !matches!(
            Path::new(&job.id).components().next(),
            Some(std::path::Component::Normal(_))
        )
    {
        return Err("任务标识无效".into());
    }
    let raw_stem = &job.id;
    let mut stem = String::new();
    for character in raw_stem.trim_start_matches('.').chars() {
        if stem.len() + character.len_utf8() > 180 {
            break;
        }
        stem.push(character);
    }
    if stem.is_empty() {
        stem.push_str("录像");
    }
    let owner =
        serde_json::json!({"version": 1, "fileId": job.id, "sourceFingerprint": job.fingerprint});
    for number in 1..=1000 {
        let name = if number == 1 {
            stem.clone()
        } else {
            format!("{stem}（{number}）")
        };
        let directory = parent.join(name);
        let ownership = directory.join("source.json");
        match fs::create_dir(&directory) {
            Ok(()) => {
                sync_directory(&parent)?;
                immutable_json(&ownership, &owner)?;
                return Ok(directory);
            }
            Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {
                scanner::reject_symlinks(&directory)?;
                if !directory.is_dir() {
                    continue;
                }
                if !path_present(&ownership)
                    .map_err(|e| format!("无法检查导出记录的来源，已有内容已保留：{e}"))?
                {
                    continue;
                }
                scanner::reject_symlinks(&ownership)?;
                if fs::metadata(&ownership).map_err(|e| e.to_string())?.len() > 8192 {
                    continue;
                }
                let bytes = fs::read(&ownership)
                    .map_err(|e| format!("无法读取导出记录的来源，已有内容已保留：{e}"))?;
                if serde_json::from_slice::<serde_json::Value>(&bytes)
                    .ok()
                    .as_ref()
                    == Some(&owner)
                {
                    return Ok(directory);
                }
            }
            Err(error) => return Err(format!("无法创建导出记录目录：{error}")),
        }
    }
    Err("导出记录目录同名冲突过多，请选择另一个保存位置".into())
}
fn recording_time_range(stem: &str, plan: export::ClipPlan) -> Option<(&str, String)> {
    let mut parts = stem.rsplitn(3, '_');
    let end = parts.next()?;
    let start = parts.next()?;
    let prefix = parts.next()?;
    if prefix.is_empty()
        || [start, end].iter().any(|stamp| {
            stamp.len() != 14
                || stamp.starts_with("0000")
                || !stamp.bytes().all(|b| b.is_ascii_digit())
        })
        || !plan.start.is_finite()
        || !plan.end.is_finite()
        || plan.start < 0.0
        || plan.end <= plan.start
    {
        return None;
    }
    // These are camera wall-clock timestamps. Do not apply the computer's timezone.
    let start = chrono::NaiveDateTime::parse_from_str(start, "%Y%m%d%H%M%S").ok()?;
    let end = chrono::NaiveDateTime::parse_from_str(end, "%Y%m%d%H%M%S").ok()?;
    if end <= start {
        return None;
    }
    let from =
        start.checked_add_signed(chrono::TimeDelta::try_seconds(plan.start.floor() as i64)?)?;
    let to = start.checked_add_signed(chrono::TimeDelta::try_seconds(plan.end.ceil() as i64)?)?;
    let from = from.format("%Y%m%d%H%M%S").to_string();
    let to = to.format("%Y%m%d%H%M%S").to_string();
    if [from.as_str(), to.as_str()]
        .iter()
        .any(|stamp| stamp.len() != 14 || stamp.starts_with("0000"))
    {
        return None;
    }
    Some((prefix, format!("{from}_{to}")))
}
fn clip_name(
    job: &FileJob,
    index: usize,
    plan: export::ClipPlan,
    collision: usize,
) -> Result<String, String> {
    let relative = Path::new(&job.relative_path);
    let raw_stem = relative
        .file_stem()
        .ok_or("原片文件名无效")?
        .to_string_lossy();
    let (prefix, mut suffix) = if let Some((prefix, range)) = recording_time_range(&raw_stem, plan)
    {
        (prefix, format!("_{range}"))
    } else {
        (
            raw_stem.as_ref(),
            if job.segments.len() > 1 {
                format!("-{}", index + 1)
            } else {
                String::new()
            },
        )
    };
    if collision > 0 {
        suffix.push_str(&format!("-{collision}"));
    }
    suffix.push_str(".mp4");
    let mut stem = String::new();
    for character in prefix.chars() {
        if stem.len() + character.len_utf8() + suffix.len() > 255 {
            break;
        }
        stem.push(character);
    }
    Ok(format!("{stem}{suffix}"))
}
fn export_path(
    output: &Path,
    job: &FileJob,
    index: usize,
    plan: export::ClipPlan,
) -> Result<PathBuf, String> {
    let segment = &job.segments[index];
    // Prefer a verified flat export before allocating a new collision suffix.
    for clip in job.outputs.iter().chain(job.previous_outputs.iter()) {
        let path = Path::new(&clip.path);
        if !clip.verified
            || clip.start != segment.start
            || clip.end != segment.end
            || clip.export_mode != plan.mode
            || clip.source_interval() != (plan.start, plan.end)
            || path.parent() != Some(output)
        {
            continue;
        }
        let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        let collision = path
            .file_stem()
            .and_then(|stem| stem.to_str())
            .and_then(|stem| stem.rsplit_once('-'))
            .and_then(|(_, number)| number.parse::<usize>().ok())
            .filter(|number| *number > 0 && *number <= 1000);
        let own_name = name == clip_name(job, index, plan, 0)?
            || collision.is_some_and(|number| {
                clip_name(job, index, plan, number).is_ok_and(|candidate| candidate == name)
            });
        if !own_name {
            continue;
        }
        if registered_clip(job, path, segment)?.is_some() {
            return Ok(path.to_path_buf());
        }
    }
    for collision in 0..=1000 {
        let path = output.join(clip_name(job, index, plan, collision)?);
        if !path_present(&path).map_err(|e| format!("无法检查导出目标，文件已保留：{e}"))?
        {
            return Ok(path);
        }
    }
    Err("导出文件同名冲突过多，请选择另一个保存位置".into())
}
fn record_output(outputs: &mut Vec<OutputClip>, clip: OutputClip) {
    if let Some(old) = outputs.iter_mut().find(|o| o.path == clip.path) {
        *old = clip;
    } else {
        outputs.push(clip);
    }
}
fn merge_output_records(previous: &[OutputClip], clips: &[OutputClip]) -> Vec<OutputClip> {
    let mut result = previous.to_vec();
    for clip in clips {
        record_output(&mut result, clip.clone());
    }
    result
}
fn move_to_quarantine_with_sync(
    source: &Path,
    directory: &Path,
    job: &FileJob,
    record: &QuarantineRecord,
    mut sync: impl FnMut(&Path) -> Result<(), String>,
    save_intent: impl FnOnce(&QuarantineRecord) -> Result<(), String>,
) -> Result<(), String> {
    create_safe_directory_with_sync(source, directory, &mut sync)?;
    atomic_json(&directory.join("original.json"), record)?;
    save_intent(record)?;
    scanner::assert_fingerprint(job)?;
    scanner::reject_symlinks(directory)?;
    rename_no_replace(Path::new(&job.path), Path::new(&record.quarantine_path))
        .map_err(|e| format!("无法移动原片到隔离区（原片未删除）：{e}"))?;
    sync(directory)?;
    if let Some(parent) = Path::new(&job.path).parent() {
        sync(parent)?;
    }
    Ok(())
}

fn sync_directory(directory: &Path) -> Result<(), String> {
    fs::File::open(directory)
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("无法同步目录 {}：{e}", directory.display()))
}
#[cfg(target_os = "macos")]
fn rename_no_replace(source: &Path, destination: &Path) -> std::io::Result<()> {
    use std::{ffi::CString, os::unix::ffi::OsStrExt};
    unsafe extern "C" {
        fn renamex_np(
            from: *const std::ffi::c_char,
            to: *const std::ffi::c_char,
            flags: u32,
        ) -> i32;
    }
    let source = CString::new(source.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "路径包含空字符"))?;
    let destination = CString::new(destination.as_os_str().as_bytes())
        .map_err(|_| std::io::Error::new(std::io::ErrorKind::InvalidInput, "路径包含空字符"))?;
    // Darwin sys/stdio.h: RENAME_EXCL = 0x4. Both C strings live for the entire call.
    let result = unsafe { renamex_np(source.as_ptr(), destination.as_ptr(), 0x4) };
    if result == 0 {
        Ok(())
    } else {
        Err(std::io::Error::last_os_error())
    }
}
#[cfg(not(target_os = "macos"))]
fn rename_no_replace(source: &Path, destination: &Path) -> std::io::Result<()> {
    fs::hard_link(source, destination)?;
    fs::remove_file(source)
}
fn create_safe_directory(root: &Path, path: &Path) -> Result<(), String> {
    create_safe_directory_with_sync(root, path, sync_directory)
}
fn create_safe_directory_with_sync(
    root: &Path,
    path: &Path,
    mut sync: impl FnMut(&Path) -> Result<(), String>,
) -> Result<(), String> {
    if !path.starts_with(root) {
        return Err("目录不属于已授权根目录".into());
    }
    scanner::reject_symlinks(root)?;
    let relative = path.strip_prefix(root).map_err(|_| "目录路径无效")?;
    let mut current = root.to_path_buf();
    for component in relative.components() {
        if !matches!(component, std::path::Component::Normal(_)) {
            return Err("目录路径不能跳转到上级".into());
        }
        current.push(component);
        match fs::symlink_metadata(&current) {
            Ok(m) if !m.is_dir() || m.file_type().is_symlink() => {
                return Err("输出或隔离目录含符号链接或非目录项".into());
            }
            Ok(_) => {
                if let Some(parent) = current.parent() {
                    sync(parent)?;
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                fs::create_dir(&current).map_err(|e| format!("无法创建目录：{e}"))?;
                let parent = current.parent().ok_or("新目录缺少父目录")?;
                sync(parent)?;
            }
            Err(e) => return Err(format!("无法访问目录：{e}")),
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn timestamp_exports_name_each_actual_interval_without_segment_numbers() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut source = job(JobStatus::Ready);
        source.relative_path = "camera/00_20261028114216_20261028115708.mp4".into();
        source.segments = vec![
            Segment {
                start: 60.0,
                end: 112.0,
                max_confidence: 0.9,
                observations: 4,
            },
            Segment {
                start: 180.0,
                end: 212.0,
                max_confidence: 0.9,
                observations: 4,
            },
        ];
        for (index, expected) in [
            "00_20261028114316_20261028114408.mp4",
            "00_20261028114516_20261028114548.mp4",
        ]
        .iter()
        .enumerate()
        {
            let segment = &source.segments[index];
            let plan = export::ClipPlan {
                mode: ExportMode::Exact,
                start: segment.start,
                end: segment.end,
            };
            assert_eq!(
                export_path(&root, &source, index, plan).unwrap(),
                root.join(expected)
            );
        }
    }
    #[test]
    fn timestamp_exports_round_outward_and_follow_fast_keyframe_boundaries() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut source = job(JobStatus::Ready);
        source.relative_path = "00_20261028114216_20261028115708.mp4".into();
        source.segments = vec![Segment {
            start: 3.3,
            end: 5.1,
            max_confidence: 0.9,
            observations: 4,
        }];
        let fast = export::plan_clip(
            ExportMode::Fast,
            &source.segments[0],
            8.0,
            &[0.0, 2.0, 4.0, 6.0],
        )
        .unwrap();
        let exact = export::plan_clip(ExportMode::Exact, &source.segments[0], 8.0, &[]).unwrap();
        assert_eq!(
            export_path(&root, &source, 0, fast).unwrap(),
            root.join("00_20261028114218_20261028114222.mp4")
        );
        assert_eq!(
            export_path(&root, &source, 0, exact).unwrap(),
            root.join("00_20261028114219_20261028114222.mp4")
        );
    }
    #[test]
    fn timestamp_exports_cross_calendar_boundaries_without_timezone_conversion() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut source = job(JobStatus::Ready);
        source.segments = vec![Segment {
            start: 1.0,
            end: 2.1,
            max_confidence: 0.9,
            observations: 4,
        }];
        for (name, expected) in [
            (
                "00_20261231235959_20270101001000.mp4",
                "00_20270101000000_20270101000002.mp4",
            ),
            (
                "门口_00_20240228235959_20240229001000.mkv",
                "门口_00_20240229000000_20240229000002.mp4",
            ),
        ] {
            source.relative_path = name.into();
            let plan = export::ClipPlan {
                mode: ExportMode::Exact,
                start: 1.0,
                end: 2.1,
            };
            assert_eq!(
                export_path(&root, &source, 0, plan).unwrap(),
                root.join(expected)
            );
        }
    }
    #[test]
    fn timestamp_exports_leave_unparseable_recording_names_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut source = job(JobStatus::Ready);
        source.segments = vec![Segment {
            start: 1.0,
            end: 2.0,
            max_confidence: 0.9,
            observations: 4,
        }];
        let plan = export::ClipPlan {
            mode: ExportMode::Exact,
            start: 1.0,
            end: 2.0,
        };
        for name in [
            "00_20260230000000_20260301000000.mp4",
            "00_20261028115708_20261028114216.mp4",
            "00_20261028114216_202610281157.mp4",
            "门口_20261223_081000.mp4",
        ] {
            source.relative_path = name.into();
            assert_eq!(
                export_path(&root, &source, 0, plan).unwrap(),
                root.join(name)
            );
        }
    }
    #[test]
    fn timestamp_exports_preserve_legacy_files_and_reuse_only_new_verified_names() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut source = job(JobStatus::Ready);
        source.relative_path = "00_20261028114216_20261028115708.mp4".into();
        source.segments = vec![Segment {
            start: 60.0,
            end: 112.0,
            max_confidence: 0.9,
            observations: 4,
        }];
        let legacy = root.join("00_20261028114216_20261028115708.mp4");
        fs::write(&legacy, b"old export").unwrap();
        source.outputs = vec![OutputClip {
            path: legacy.to_string_lossy().into_owned(),
            start: 60.0,
            end: 112.0,
            source_start: Some(60.0),
            source_end: Some(112.0),
            export_mode: ExportMode::Exact,
            size: 10,
            duration: 52.0,
            verified: true,
        }];
        let plan = export::ClipPlan {
            mode: ExportMode::Exact,
            start: 60.0,
            end: 112.0,
        };
        let new_path = root.join("00_20261028114316_20261028114408.mp4");
        assert_eq!(export_path(&root, &source, 0, plan).unwrap(), new_path);
        fs::write(&new_path, b"unrelated").unwrap();
        let available = root.join("00_20261028114316_20261028114408-1.mp4");
        assert_eq!(export_path(&root, &source, 0, plan).unwrap(), available);
        fs::write(&available, b"new export").unwrap();
        source.outputs.push(OutputClip {
            path: available.to_string_lossy().into_owned(),
            ..source.outputs[0].clone()
        });
        assert_eq!(export_path(&root, &source, 0, plan).unwrap(), available);
        assert_eq!(fs::read(legacy).unwrap(), b"old export");
        assert_eq!(fs::read(new_path).unwrap(), b"unrelated");
    }
    #[test]
    fn shutdown_rejects_new_scans_and_configuration_changes() {
        let dir = tempfile::tempdir().unwrap();
        let engine = Engine::new(dir.path(), None).unwrap();
        engine.shutdown();
        assert!(engine.scan_source().unwrap_err().contains("正在退出"));
        assert!(
            engine
                .update_settings(Settings::default())
                .unwrap_err()
                .contains("正在退出")
        );
        assert!(!engine.snapshot().unwrap().running);
    }
    #[test]
    #[cfg(unix)]
    fn shutdown_stops_active_workers_and_preserves_originals() {
        let (dir, engine) = analysis_project(true, 2);
        engine.start_analysis(None).unwrap();
        let started = Instant::now();
        while !engine
            .snapshot()
            .unwrap()
            .files
            .iter()
            .any(|f| f.status == JobStatus::Analyzing)
            && started.elapsed() < Duration::from_secs(2)
        {
            thread::sleep(Duration::from_millis(10));
        }
        assert!(engine.snapshot().unwrap().running);
        engine.shutdown();
        assert!(started.elapsed() < Duration::from_secs(4));
        let snapshot = engine.snapshot().unwrap();
        assert!(!snapshot.running);
        assert!(
            snapshot
                .files
                .iter()
                .all(|f| f.status == JobStatus::Queued && f.processed_at.is_none())
        );
        for file in &snapshot.files {
            assert_eq!(fs::read(&file.path).unwrap(), b"original");
        }
        assert!(
            engine
                .start_analysis(None)
                .unwrap_err()
                .contains("正在退出")
        );
        drop(engine);
        let reopened = Engine::new(&dir.path().join("data"), None)
            .unwrap()
            .snapshot()
            .unwrap();
        assert!(reopened.files.iter().all(|f| f.status == JobStatus::Queued));
    }
    #[test]
    fn export_metadata_preserves_unrelated_content_and_reuses_only_its_own_directory() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let mut source = job(JobStatus::Ready);
        fs::create_dir_all(root.join(".personcut/id")).unwrap();
        fs::write(root.join(".personcut/id/重要文件.txt"), b"unrelated").unwrap();
        let allocated = export_metadata_directory(&root, &source).unwrap();
        assert_eq!(allocated, root.join(".personcut/id（2）"));
        assert_eq!(
            fs::read(root.join(".personcut/id/重要文件.txt")).unwrap(),
            b"unrelated"
        );
        assert_eq!(
            export_metadata_directory(&root, &source).unwrap(),
            allocated
        );
        source.id = "another-source".into();
        assert_eq!(
            export_metadata_directory(&root, &source).unwrap(),
            root.join(".personcut/another-source")
        );
    }
    #[test]
    #[cfg(unix)]
    fn export_metadata_rejects_a_replaced_directory_symlink() {
        let dir = tempfile::tempdir().unwrap();
        let outside = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let source = job(JobStatus::Ready);
        let allocated = export_metadata_directory(&root, &source).unwrap();
        fs::rename(&allocated, outside.path().join("records")).unwrap();
        std::os::unix::fs::symlink(outside.path().join("records"), &allocated).unwrap();
        assert!(export_metadata_directory(&root, &source).is_err());
        assert!(outside.path().join("records/source.json").is_file());
    }
    #[cfg(unix)]
    fn analysis_project(block: bool, workers: u64) -> (tempfile::TempDir, Arc<Engine>) {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("source")).unwrap();
        fs::create_dir(root.join("output")).unwrap();
        for name in ["a.mp4", "b.mp4", "c.mp4", "broken.mp4"] {
            fs::write(root.join("source").join(name), b"original").unwrap();
        }
        let scripts = [
            ("ffprobe", "#!/bin/sh\necho '{\"streams\":[{\"codec_type\":\"video\",\"width\":640,\"height\":360,\"avg_frame_rate\":\"2/1\"}],\"format\":{\"duration\":\"1\"}}'\n".to_string()),
            ("ffmpeg", "#!/bin/sh\ncase \"$*\" in *broken.mp4*) exit 7;; esac\nprintf raw\n".to_string()),
            // Consume the decoder's pipe, like the real helper, before exiting.
            // Otherwise a scheduled-late decoder can receive SIGPIPE from this fixture.
            ("detector", format!("#!/bin/sh\n/bin/cat >/dev/null\necho '{{\"frame\":0,\"time\":0,\"confidence\":0,\"boxes\":[]}}'\n{}\necho '{{\"frame\":1,\"time\":0.5,\"confidence\":0,\"boxes\":[]}}'\n", if block { "exec /bin/sleep 10" } else { "/bin/sleep 0.2" })),
        ];
        for (name, body) in scripts {
            let path = root.join(name);
            fs::write(&path, body).unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
        }
        let engine = Engine::new(&root.join("data"), Some(root.join("detector"))).unwrap();
        let mut value = serde_json::to_value(Settings::default()).unwrap();
        value["sourceDir"] = root.join("source").to_string_lossy().into_owned().into();
        value["outputDir"] = root.join("output").to_string_lossy().into_owned().into();
        value["stableSeconds"] = 0.into();
        value["analysisWorkers"] = workers.into();
        value["ffmpegPath"] = root.join("ffmpeg").to_string_lossy().into_owned().into();
        value["ffprobePath"] = root.join("ffprobe").to_string_lossy().into_owned().into();
        engine
            .update_settings(serde_json::from_value(value).unwrap())
            .unwrap();
        engine.scan_source().unwrap();
        (dir, engine)
    }
    #[test]
    #[cfg(unix)]
    fn analysis_overlaps_two_files_and_pause_stops_the_whole_queue() {
        let (_dir, engine) = analysis_project(true, 2);
        let (sender, receiver) = std::sync::mpsc::channel();
        engine.set_listener(Arc::new(move |s| {
            let active = s
                .files
                .iter()
                .filter(|f| f.status == JobStatus::Analyzing)
                .count();
            let _ = sender.send(active);
        }));
        engine.start_analysis(None).unwrap();
        let started = Instant::now();
        let mut overlap = false;
        let mut maximum = 0;
        while started.elapsed() < Duration::from_secs(2) {
            if let Ok(active) = receiver.recv_timeout(Duration::from_millis(100)) {
                maximum = maximum.max(active);
                if active == 2 {
                    overlap = true;
                    break;
                }
            }
        }
        assert!(engine.start_analysis(None).is_err());
        engine.pause().unwrap();
        engine.wait_idle();
        let final_state = engine.snapshot().unwrap();
        assert!(overlap, "two selected files should analyze concurrently");
        assert!(maximum <= 2);
        assert!(!final_state.running);
        assert!(
            final_state
                .files
                .iter()
                .all(|f| f.status == JobStatus::Queued)
        );
        assert!(final_state.files.iter().all(|f| f.processed_at.is_none()));
        assert!(started.elapsed() < Duration::from_secs(4));
    }
    #[test]
    #[cfg(unix)]
    fn analysis_keeps_completed_results_and_continues_after_one_decoder_fails() {
        let (dir, engine) = analysis_project(false, 2);
        engine.start_analysis(None).unwrap();
        engine.wait_idle();
        let snapshot = engine.snapshot().unwrap();
        assert!(!snapshot.running);
        for file in &snapshot.files {
            assert_eq!(fs::read(&file.path).unwrap(), b"original");
            if file.name == "broken.mp4" {
                assert_eq!(file.status, JobStatus::Failed);
                assert!(file.processed_at.is_none());
            } else {
                assert_eq!(
                    file.status,
                    JobStatus::Empty,
                    "{}: {:?}",
                    file.name,
                    file.error
                );
                assert_eq!(file.analyzed_frames, 2);
                assert!(file.processed_at.is_some());
            }
        }
        let data = dir.path().canonicalize().unwrap().join("data");
        engine.shutdown();
        drop(engine);
        let reopened = Engine::new(&data, None).unwrap().snapshot().unwrap();
        assert_eq!(reopened.stats.analyzed_files, 3);
        assert_eq!(
            reopened
                .files
                .iter()
                .filter(|f| f.status == JobStatus::Failed)
                .count(),
            1
        );
    }
    #[test]
    #[cfg(unix)]
    fn resource_saving_analysis_never_starts_a_second_file_before_pause() {
        let (_dir, engine) = analysis_project(true, 1);
        engine.start_analysis(None).unwrap();
        thread::sleep(Duration::from_millis(300));
        let snapshot = engine.snapshot().unwrap();
        engine.pause().unwrap();
        engine.wait_idle();
        assert_eq!(
            snapshot
                .files
                .iter()
                .filter(|f| f.status == JobStatus::Analyzing)
                .count(),
            1
        );
    }
    fn job(status: JobStatus) -> FileJob {
        let mut job = crate::scanner::new_job(
            "id".into(),
            "/source/a.mp4".into(),
            "a.mp4".into(),
            1,
            "date".into(),
            "fp".into(),
        );
        job.status = status;
        job.duration = Some(1.0);
        job.processed_at = Some(now());
        job.analyzed_frames = 1;
        job.total_frames = 1;
        job
    }
    #[test]
    fn empty_requires_exact_explicit_confirmation() {
        assert!(quarantine_guard(&job(JobStatus::Empty), "").is_err());
        assert!(quarantine_guard(&job(JobStatus::Empty), "yes").is_err());
        assert!(quarantine_guard(&job(JobStatus::Empty), "移入隔离区").is_ok());
    }
    #[test]
    fn incomplete_empty_analysis_cannot_be_quarantined() {
        let mut incomplete = job(JobStatus::Empty);
        incomplete.processed_at = None;
        assert!(quarantine_guard(&incomplete, "移入隔离区").is_err());
    }
    #[test]
    fn unverified_or_unanalyzed_files_cannot_be_quarantined() {
        for status in [
            JobStatus::Queued,
            JobStatus::Analyzing,
            JobStatus::Ready,
            JobStatus::Failed,
            JobStatus::Exported,
        ] {
            assert!(quarantine_guard(&job(status), "移入隔离区").is_err());
        }
    }
    fn project() -> (tempfile::TempDir, Arc<Engine>, String) {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("source")).unwrap();
        fs::create_dir(root.join("output")).unwrap();
        let path = root.join("source/a.mp4");
        fs::write(&path, b"original").unwrap();
        let engine = Engine::new(&root.join("data"), Some(root.join("missing-detector"))).unwrap();
        let settings = Settings {
            source_dir: root.join("source").to_string_lossy().into_owned(),
            output_dir: root.join("output").to_string_lossy().into_owned(),
            stable_seconds: 0,
            ..Settings::default()
        };
        engine.update_settings(settings).unwrap();
        engine.scan_source().unwrap();
        let id = engine.snapshot().unwrap().files[0].id.clone();
        engine
            .mutate(|m| {
                let f = &mut m.files[0];
                f.status = JobStatus::Empty;
                f.duration = Some(1.0);
                f.processed_at = Some(now());
                f.analyzed_frames = 1;
                f.total_frames = 1;
                Ok(())
            })
            .unwrap();
        (dir, engine, id)
    }
    #[test]
    fn quarantine_and_restore_preserve_original_bytes() {
        let (_dir, engine, id) = project();
        let path = engine.snapshot().unwrap().files[0].path.clone();
        assert!(engine.quarantine_files(vec![id.clone()], "").is_err());
        assert!(Path::new(&path).exists());
        let snapshot = engine
            .quarantine_files(vec![id.clone()], "移入隔离区")
            .unwrap();
        assert_eq!(snapshot.files[0].status, JobStatus::Quarantined);
        assert!(!Path::new(&path).exists());
        let snapshot = engine.restore_files(vec![id]).unwrap();
        assert_eq!(snapshot.files[0].status, JobStatus::Empty);
        assert_eq!(fs::read(path).unwrap(), b"original");
    }
    #[test]
    fn restore_never_overwrites_existing_original() {
        let (_dir, engine, id) = project();
        let path = engine.snapshot().unwrap().files[0].path.clone();
        engine
            .quarantine_files(vec![id.clone()], "移入隔离区")
            .unwrap();
        fs::write(&path, b"replacement").unwrap();
        assert!(engine.restore_files(vec![id]).is_err());
        assert_eq!(fs::read(path).unwrap(), b"replacement");
        assert_eq!(
            engine.snapshot().unwrap().files[0].status,
            JobStatus::Quarantined
        );
    }
    #[test]
    fn changed_fingerprint_prevents_quarantine() {
        let (_dir, engine, id) = project();
        let path = engine.snapshot().unwrap().files[0].path.clone();
        fs::write(&path, b"changed original").unwrap();
        assert!(engine.quarantine_files(vec![id], "移入隔离区").is_err());
        assert!(Path::new(&path).exists());
    }
    #[test]
    fn unregistered_preview_is_rejected() {
        let (dir, engine, _) = project();
        let unrelated = dir.path().canonicalize().unwrap().join("secret.mp4");
        fs::write(&unrelated, b"secret").unwrap();
        assert!(engine.preview_path(unrelated.to_str().unwrap()).is_err());
        assert!(
            engine
                .preview_path(&engine.snapshot().unwrap().files[0].path)
                .is_ok()
        );
    }
    #[test]
    fn settings_validation_failure_releases_worker_guard() {
        let (_dir, engine, _) = project();
        let mut settings = engine.snapshot().unwrap().settings;
        settings.sample_fps = 0.0;
        assert!(engine.update_settings(settings).is_err());
        assert!(!engine.snapshot().unwrap().running);
        assert!(engine.scan_source().is_ok());
    }
    #[test]
    fn switching_export_mode_makes_failed_export_retryable_without_analysis() {
        let (_dir, engine, _) = project();
        engine
            .mutate(|m| {
                let file = &mut m.files[0];
                file.status = JobStatus::Failed;
                file.error = Some("当前容器无法复制".into());
                file.segments = vec![Segment {
                    start: 0.0,
                    end: 1.0,
                    max_confidence: 0.9,
                    observations: 1,
                }];
                Ok(())
            })
            .unwrap();
        let mut settings = engine.snapshot().unwrap().settings;
        settings.export_mode = ExportMode::Exact;
        let updated = engine.update_settings(settings).unwrap();
        assert_eq!(updated.files[0].status, JobStatus::Ready);
        assert_eq!(updated.files[0].analyzed_frames, 1);
        assert_eq!(updated.files[0].segments.len(), 1);
        assert!(updated.files[0].error.is_none());
    }
    #[test]
    fn pending_submission_never_authorizes_existing_colliding_clip() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("clip.mp4");
        fs::write(&path, b"unrelated").unwrap();
        let mut job = job(JobStatus::Ready);
        let segment = Segment {
            start: 1.0,
            end: 3.0,
            max_confidence: 0.8,
            observations: 4,
        };
        job.outputs.push(OutputClip {
            path: path.to_string_lossy().into_owned(),
            start: 1.0,
            end: 3.0,
            size: 9,
            duration: 2.0,
            verified: false,
            export_mode: ExportMode::Exact,
            source_start: None,
            source_end: None,
        });
        assert!(registered_clip(&job, &path, &segment).is_err());
        assert_eq!(fs::read(path).unwrap(), b"unrelated");
    }
    #[test]
    fn quarantine_rejects_fast_clip_that_omits_part_of_requested_interval() {
        let mut value = serde_json::to_value(job(JobStatus::Exported)).unwrap();
        value["duration"] = 10.0.into();
        value["processedAt"] = now().into();
        value["analyzedFrames"] = 20.into();
        value["segments"] = serde_json::json!([
            {"start": 3.3, "end": 5.1, "maxConfidence": 0.8, "observations": 4}
        ]);
        value["outputs"] = serde_json::json!([
            {"path": "/output/clip.mp4", "start": 3.3, "end": 5.1,
             "sourceStart": 4.0, "sourceEnd": 6.0, "exportMode": "fast",
             "size": 100, "duration": 2.0, "verified": true}
        ]);
        let job: FileJob = serde_json::from_value(value).unwrap();
        assert!(quarantine_guard(&job, "").is_err());
    }
    #[test]
    fn absent_pending_output_can_be_submitted_and_verified_output_is_retained() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap().join("clip.mp4");
        let mut job = job(JobStatus::Ready);
        let segment = Segment {
            start: 1.0,
            end: 3.0,
            max_confidence: 0.8,
            observations: 4,
        };
        job.outputs.push(OutputClip {
            path: path.to_string_lossy().into_owned(),
            start: 1.0,
            end: 3.0,
            size: 9,
            duration: 2.0,
            verified: false,
            export_mode: ExportMode::Exact,
            source_start: None,
            source_end: None,
        });
        assert!(registered_clip(&job, &path, &segment).unwrap().is_none());
        fs::write(&path, b"completed").unwrap();
        job.outputs[0].verified = true;
        assert!(
            registered_clip(&job, &path, &segment)
                .unwrap()
                .unwrap()
                .verified
        );
    }
    #[test]
    fn failed_parent_sync_prevents_first_and_subsequent_quarantine_moves() {
        for existing_root in [false, true] {
            let (_dir, engine, _) = project();
            let job = engine.snapshot().unwrap().files[0].clone();
            let source = Path::new(&job.path).parent().unwrap();
            let quarantine = source.join(".personcut-quarantine");
            if existing_root {
                fs::create_dir(&quarantine).unwrap();
            }
            let directory = quarantine.join("unique");
            let record = QuarantineRecord {
                original_path: job.path.clone(),
                quarantine_path: directory.join(&job.name).to_string_lossy().into_owned(),
                previous_status: JobStatus::Empty,
            };
            let expected_parent = if existing_root {
                quarantine.clone()
            } else {
                source.to_path_buf()
            };
            let mut attempted = Vec::new();
            let mut saved = false;
            let result = move_to_quarantine_with_sync(
                source,
                &directory,
                &job,
                &record,
                |path| {
                    attempted.push(path.to_path_buf());
                    if path == expected_parent {
                        Err("模拟 NAS 同步失败".into())
                    } else {
                        sync_directory(path)
                    }
                },
                |_| {
                    saved = true;
                    Ok(())
                },
            );
            assert!(result.is_err());
            assert!(Path::new(&job.path).exists());
            assert!(!Path::new(&record.quarantine_path).exists());
            assert!(!saved);
            assert_eq!(
                attempted,
                if existing_root {
                    vec![source.to_path_buf(), expected_parent]
                } else {
                    vec![expected_parent]
                }
            );
        }
    }
    #[test]
    fn watch_start_errors_are_logged_once_until_error_changes() {
        let (_dir, engine, _) = project();
        let mut last_error = None;
        engine
            .record_watch_start_error(&mut last_error, "缺少检测助手".into())
            .unwrap();
        engine
            .record_watch_start_error(&mut last_error, "缺少检测助手".into())
            .unwrap();
        assert_eq!(
            engine
                .snapshot()
                .unwrap()
                .activity
                .iter()
                .filter(|a| a.level == "error")
                .count(),
            1
        );
        engine
            .record_watch_start_error(&mut last_error, "缺少 FFmpeg".into())
            .unwrap();
        assert_eq!(
            engine
                .snapshot()
                .unwrap()
                .activity
                .iter()
                .filter(|a| a.level == "error")
                .count(),
            2
        );
    }
}
