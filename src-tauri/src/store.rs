use crate::models::*;
use fs2::FileExt;
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    path::{Path, PathBuf},
};

pub struct Store {
    pub dir: PathBuf,
    _lock: File,
}
impl Store {
    pub fn open(dir: &Path) -> Result<(Self, Manifest), String> {
        fs::create_dir_all(dir).map_err(|e| format!("无法创建应用数据目录：{e}"))?;
        let dir = dir
            .canonicalize()
            .map_err(|e| format!("应用数据目录不可访问：{e}"))?;
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .open(dir.join("manifest.lock"))
            .map_err(|e| format!("无法打开数据锁：{e}"))?;
        FileExt::try_lock_exclusive(&lock)
            .map_err(|_| "另一个 PersonCut 实例正在使用此数据目录")?;
        let mut manifest = read_manifest_with_lookup(&dir.join("manifest.json"), path_present)?;
        if manifest.version > 1 {
            return Err("任务清单来自更新版本的 PersonCut，请使用对应版本".into());
        }
        for job in &mut manifest.files {
            if job.status == JobStatus::Analyzing {
                job.status = JobStatus::Queued;
                job.error = Some("上次运行中断，等待重新开始当前文件".into());
            } else if job.status == JobStatus::Exporting {
                job.status = JobStatus::Ready;
                job.error = Some("上次导出中断，分析和已完成片段已保留，请继续导出".into());
            }
        }
        recover_removals(&mut manifest);
        recover_quarantine(&mut manifest);
        let store = Self { dir, _lock: lock };
        store.save(&manifest)?;
        Ok((store, manifest))
    }
    pub fn save(&self, manifest: &Manifest) -> Result<(), String> {
        atomic_json(&self.dir.join("manifest.json"), manifest)
    }
}

pub fn atomic_json(path: &Path, value: &impl serde::Serialize) -> Result<(), String> {
    let parent = path.parent().ok_or("清单路径无效")?;
    let mut temporary =
        tempfile::NamedTempFile::new_in(parent).map_err(|e| format!("无法创建临时清单：{e}"))?;
    serde_json::to_writer_pretty(&mut temporary, value)
        .map_err(|e| format!("无法序列化任务清单：{e}"))?;
    temporary
        .flush()
        .map_err(|e| format!("无法写入任务清单：{e}"))?;
    temporary
        .as_file()
        .sync_all()
        .map_err(|e| format!("无法同步任务清单：{e}"))?;
    temporary
        .persist(path)
        .map_err(|e| format!("无法原子保存任务清单：{e}"))?;
    File::open(parent)
        .and_then(|f| f.sync_all())
        .map_err(|e| format!("无法同步数据目录：{e}"))?;
    Ok(())
}

fn recover_quarantine(manifest: &mut Manifest) {
    recover_quarantine_with_lookup(manifest, path_present, |path| {
        crate::scanner::fingerprint(path).map(|f| f.2)
    });
}

fn recover_removals(manifest: &mut Manifest) {
    for (id, record) in manifest.removals.clone() {
        if record.completed_at.is_some() {
            continue;
        }
        let Some(index) = manifest.files.iter().position(|j| j.id == id) else {
            continue;
        };
        let path = Path::new(&record.path);
        let registered = record.path == manifest.files[index].path
            || manifest
                .quarantine
                .get(&id)
                .is_some_and(|q| q.quarantine_path == record.path);
        let unchanged = registered
            && crate::scanner::validate_roots(
                Path::new(&manifest.settings.source_dir),
                Path::new(&manifest.settings.output_dir),
            )
            .is_ok_and(|(source, _)| path.starts_with(source))
            && crate::scanner::fingerprint(path)
                .is_ok_and(|f| f.2 == manifest.files[index].fingerprint);
        let (level, message) = if unchanged {
            manifest.files[index].status = if manifest.quarantine.contains_key(&id) {
                JobStatus::Quarantined
            } else {
                record.previous_status
            };
            manifest.removals.remove(&id);
            (
                "warning",
                "上次删除未完成，原片仍在原位置，已保留；请重新复核后操作。",
            )
        } else {
            manifest.files[index].status = JobStatus::RemovalPending;
            (
                "error",
                "上次原片删除结果尚未确认。请检查系统回收站或原片目录，恢复原片后重新扫描；程序不会再次删除。",
            )
        };
        manifest.files[index].error = Some(message.into());
        if !manifest
            .activity
            .iter()
            .any(|a| a.file_id.as_ref() == Some(&id) && a.message == message)
        {
            manifest.activity.push(Activity {
                id: uuid::Uuid::new_v4().to_string(),
                at: now(),
                level: level.into(),
                message: message.into(),
                file_id: Some(id),
            });
            if manifest.activity.len() > 300 {
                manifest.activity.remove(0);
            }
        }
    }
}

pub fn path_present(path: &Path) -> std::io::Result<bool> {
    match fs::symlink_metadata(path) {
        Ok(_) => Ok(true),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(false),
        Err(error) => Err(error),
    }
}
fn read_manifest_with_lookup(
    path: &Path,
    lookup: impl Fn(&Path) -> std::io::Result<bool>,
) -> Result<Manifest, String> {
    if lookup(path).map_err(|e| format!("无法检查任务清单，原文件已保留：{e}"))? {
        serde_json::from_slice(&fs::read(path).map_err(|e| format!("无法读取任务清单：{e}"))?)
            .map_err(|e| format!("任务清单损坏，已保留原文件，请恢复备份：{e}"))
    } else {
        Ok(Manifest {
            version: 1,
            ..Manifest::default()
        })
    }
}
fn recover_quarantine_with_lookup(
    manifest: &mut Manifest,
    lookup: impl Fn(&Path) -> std::io::Result<bool>,
    fingerprint: impl Fn(&Path) -> Result<String, String>,
) {
    for (id, record) in manifest.quarantine.clone() {
        if manifest
            .removals
            .get(&id)
            .is_some_and(|r| r.completed_at.is_none())
        {
            continue;
        }
        let Some(index) = manifest.files.iter().position(|j| j.id == id) else {
            continue;
        };
        let result = (|| -> Result<Option<JobStatus>, String> {
            let original = lookup(Path::new(&record.original_path))
                .map_err(|e| format!("原片位置检查失败：{e}"))?;
            let quarantined = lookup(Path::new(&record.quarantine_path))
                .map_err(|e| format!("隔离区检查失败，请检查 NAS 挂载：{e}"))?;
            let existing = match (original, quarantined) {
                (false, true) => &record.quarantine_path,
                (true, false) => &record.original_path,
                _ => return Err("隔离操作状态不一致，请检查原片和隔离区，程序不会覆盖文件".into()),
            };
            if fingerprint(Path::new(existing))? != manifest.files[index].fingerprint {
                return Err("原片位置存在不同文件，隔离记录已保留，请人工检查".into());
            }
            Ok(if quarantined {
                Some(JobStatus::Quarantined)
            } else {
                None
            })
        })();
        match result {
            Ok(Some(status)) => {
                manifest.files[index].status = status;
                manifest.files[index].error = None;
            }
            Ok(None) => {
                manifest.files[index].status = record.previous_status;
                manifest.files[index].error = None;
                manifest.quarantine.remove(&id);
            }
            Err(error) => {
                manifest.files[index].error = Some(error.clone());
                if !manifest.activity.iter().any(|a| {
                    a.level == "error" && a.file_id.as_ref() == Some(&id) && a.message == error
                }) {
                    manifest.activity.push(Activity {
                        id: uuid::Uuid::new_v4().to_string(),
                        at: now(),
                        level: "error".into(),
                        message: error,
                        file_id: Some(id),
                    });
                    if manifest.activity.len() > 300 {
                        manifest.activity.remove(0);
                    }
                }
            }
        }
    }
}
pub fn immutable_json(path: &Path, value: &serde_json::Value) -> Result<(), String> {
    let parent = path.parent().ok_or("元数据路径无效")?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)
        .map_err(|e| format!("无法创建元数据临时文件：{e}"))?;
    serde_json::to_writer_pretty(&mut temporary, value)
        .map_err(|e| format!("无法序列化导出元数据：{e}"))?;
    temporary
        .flush()
        .and_then(|_| temporary.as_file().sync_all())
        .map_err(|e| format!("无法同步导出元数据：{e}"))?;
    match temporary.persist_noclobber(path) {
        Ok(_) => File::open(parent)
            .and_then(|f| f.sync_all())
            .map_err(|e| format!("无法同步元数据目录：{e}")),
        Err(error) if error.error.kind() == std::io::ErrorKind::AlreadyExists => {
            crate::scanner::reject_symlinks(path)?;
            let mut file =
                File::open(path).map_err(|e| format!("现有导出元数据不可读取，文件已保留：{e}"))?;
            if file.metadata().map_err(|e| e.to_string())?.len() > 16_777_216 {
                return Err("现有导出元数据过大，文件已保留".into());
            }
            let mut bytes = Vec::new();
            std::io::Read::read_to_end(&mut std::io::Read::take(&mut file, 16_777_217), &mut bytes)
                .map_err(|e| format!("无法读取现有元数据：{e}"))?;
            let mut existing: serde_json::Value = serde_json::from_slice(&bytes).map_err(
                |_| "source.json 已被其他文件占用，程序不会覆盖，请更换输出目录或移走无关文件",
            )?;
            let mut expected = value.clone();
            if let Some(object) = existing.as_object_mut() {
                object.remove("exportedAt");
            }
            if let Some(object) = expected.as_object_mut() {
                object.remove("exportedAt");
            }
            if existing != expected {
                return Err("source.json 已存在且内容不属于本次已验证导出，程序不会覆盖，请更换输出目录或移走无关文件".into());
            }
            Ok(())
        }
        Err(error) => Err(format!("无法提交导出元数据，现有文件已保留：{error}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn saved_settings_survive_reopen() {
        let dir = tempfile::tempdir().unwrap();
        let (store, mut manifest) = Store::open(dir.path()).unwrap();
        manifest.settings.sample_fps = 4.0;
        store.save(&manifest).unwrap();
        drop(store);
        let (_, manifest) = Store::open(dir.path()).unwrap();
        assert_eq!(manifest.settings.sample_fps, 4.0);
    }
    #[test]
    fn corrupt_manifest_is_reported_without_reset() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("manifest.json"), b"broken").unwrap();
        assert!(Store::open(dir.path()).is_err());
        assert_eq!(
            fs::read(dir.path().join("manifest.json")).unwrap(),
            b"broken"
        );
    }
    #[test]
    fn second_process_cannot_open_same_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let (_store, _) = Store::open(dir.path()).unwrap();
        assert!(Store::open(dir.path()).is_err());
    }
    #[test]
    fn crash_recovers_inflight_job_to_queue() {
        let dir = tempfile::tempdir().unwrap();
        let (store, mut manifest) = Store::open(dir.path()).unwrap();
        let mut job = crate::scanner::new_job(
            "id".into(),
            "/source/a.mp4".into(),
            "a.mp4".into(),
            1,
            "date".into(),
            "fp".into(),
        );
        job.status = JobStatus::Analyzing;
        manifest.files.push(job);
        store.save(&manifest).unwrap();
        drop(store);
        let (_, manifest) = Store::open(dir.path()).unwrap();
        assert_eq!(manifest.files[0].status, JobStatus::Queued);
    }
    #[test]
    fn interrupted_quarantine_is_recovered_from_durable_intent() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        let source = root.join("a.mp4");
        let target = root.join("quarantine.mp4");
        fs::write(&source, b"original").unwrap();
        let (store, mut manifest) = Store::open(&root.join("data")).unwrap();
        let mut job = crate::scanner::new_job(
            "id".into(),
            source.to_string_lossy().into_owned(),
            "a.mp4".into(),
            8,
            "date".into(),
            crate::scanner::fingerprint(&source).unwrap().2,
        );
        job.status = JobStatus::Empty;
        manifest.files.push(job);
        manifest.quarantine.insert(
            "id".into(),
            QuarantineRecord {
                original_path: source.to_string_lossy().into_owned(),
                quarantine_path: target.to_string_lossy().into_owned(),
                previous_status: JobStatus::Empty,
            },
        );
        store.save(&manifest).unwrap();
        fs::rename(&source, &target).unwrap();
        drop(store);
        let (_, manifest) = Store::open(&root.join("data")).unwrap();
        assert_eq!(manifest.files[0].status, JobStatus::Quarantined);
        assert_eq!(fs::read(target).unwrap(), b"original");
    }
    #[test]
    fn interrupted_export_preserves_completed_analysis_and_output_registration() {
        let dir = tempfile::tempdir().unwrap();
        let (store, mut manifest) = Store::open(dir.path()).unwrap();
        let mut job = crate::scanner::new_job(
            "id".into(),
            "/source/a.mp4".into(),
            "a.mp4".into(),
            1,
            "date".into(),
            "fp".into(),
        );
        job.status = JobStatus::Exporting;
        job.duration = Some(10.0);
        job.processed_at = Some(now());
        job.analyzed_frames = 20;
        job.segments.push(Segment {
            start: 1.0,
            end: 3.0,
            max_confidence: 0.8,
            observations: 4,
        });
        job.outputs.push(OutputClip {
            path: "/output/clip.mp4".into(),
            start: 1.0,
            end: 3.0,
            size: 8,
            duration: 2.0,
            verified: true,
            export_mode: ExportMode::Exact,
            source_start: None,
            source_end: None,
        });
        manifest.files.push(job);
        store.save(&manifest).unwrap();
        drop(store);
        let (_, recovered) = Store::open(dir.path()).unwrap();
        let job = &recovered.files[0];
        assert_eq!(job.status, JobStatus::Ready);
        assert_eq!(job.analyzed_frames, 20);
        assert_eq!(job.segments.len(), 1);
        assert!(job.outputs[0].verified);
    }
    #[test]
    fn manifest_lookup_error_never_becomes_default_manifest() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("manifest.json");
        fs::write(&path, br#"{"version":1}"#).unwrap();
        assert!(
            read_manifest_with_lookup(&path, |_| Err(std::io::Error::from(
                std::io::ErrorKind::PermissionDenied
            )))
            .is_err()
        );
        assert_eq!(fs::read(path).unwrap(), br#"{"version":1}"#);
    }
    fn recovery_fixture() -> (tempfile::TempDir, Manifest) {
        let dir = tempfile::tempdir().unwrap();
        let source = dir.path().join("a.mp4");
        fs::write(&source, b"original").unwrap();
        let mut manifest = Manifest::default();
        let mut job = crate::scanner::new_job(
            "id".into(),
            source.to_string_lossy().into_owned(),
            "a.mp4".into(),
            8,
            "date".into(),
            "original-fp".into(),
        );
        job.status = JobStatus::Quarantined;
        manifest.files.push(job);
        manifest.quarantine.insert(
            "id".into(),
            QuarantineRecord {
                original_path: source.to_string_lossy().into_owned(),
                quarantine_path: dir
                    .path()
                    .join("unavailable/a.mp4")
                    .to_string_lossy()
                    .into_owned(),
                previous_status: JobStatus::Empty,
            },
        );
        (dir, manifest)
    }
    #[test]
    fn quarantine_lookup_error_retains_journal_with_accessible_original() {
        let (_dir, mut manifest) = recovery_fixture();
        recover_quarantine_with_lookup(
            &mut manifest,
            |p| {
                if p.to_string_lossy().contains("unavailable") {
                    Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))
                } else {
                    Ok(true)
                }
            },
            |_| Ok("original-fp".into()),
        );
        assert!(manifest.quarantine.contains_key("id"));
        assert_eq!(manifest.files[0].status, JobStatus::Quarantined);
        assert!(manifest.files[0].error.is_some());
    }
    #[test]
    fn replacement_original_does_not_discard_quarantine_journal() {
        let (_dir, mut manifest) = recovery_fixture();
        recover_quarantine_with_lookup(
            &mut manifest,
            |p| Ok(!p.to_string_lossy().contains("unavailable")),
            |_| Ok("replacement-fp".into()),
        );
        assert!(manifest.quarantine.contains_key("id"));
        assert_eq!(manifest.files[0].status, JobStatus::Quarantined);
    }
    #[test]
    fn sidecar_created_during_export_is_preserved() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap().join("source.json");
        let expected = serde_json::json!({"fileId":"app", "sourceFingerprint":"fp"});
        fs::write(&path, b"unrelated concurrent creation").unwrap();
        assert!(immutable_json(&path, &expected).is_err());
        assert_eq!(fs::read(path).unwrap(), b"unrelated concurrent creation");
    }
    #[test]
    fn replaced_sidecar_is_preserved_and_valid_sidecar_can_be_reused() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().canonicalize().unwrap().join("source.json");
        let expected =
            serde_json::json!({"fileId":"app", "sourceFingerprint":"fp", "exportedAt":"first"});
        immutable_json(&path, &expected).unwrap();
        let bytes = fs::read(&path).unwrap();
        let retry =
            serde_json::json!({"fileId":"app", "sourceFingerprint":"fp", "exportedAt":"retry"});
        immutable_json(&path, &retry).unwrap();
        assert_eq!(fs::read(&path).unwrap(), bytes);
        fs::write(&path, b"unrelated replacement").unwrap();
        assert!(immutable_json(&path, &retry).is_err());
        assert_eq!(fs::read(path).unwrap(), b"unrelated replacement");
    }
}
