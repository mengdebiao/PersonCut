use super::*;

fn project(count: usize) -> (tempfile::TempDir, Arc<Engine>, Vec<RemovalTarget>) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().canonicalize().unwrap();
    fs::create_dir(root.join("source")).unwrap();
    fs::create_dir(root.join("output")).unwrap();
    for n in 0..count {
        fs::write(root.join(format!("source/{n}.mp4")), b"original").unwrap();
    }
    let engine = Engine::new(&root.join("data"), None).unwrap();
    engine
        .update_settings(Settings {
            source_dir: root.join("source").to_string_lossy().into(),
            output_dir: root.join("output").to_string_lossy().into(),
            stable_seconds: 0,
            ..Settings::default()
        })
        .unwrap();
    engine.scan_source().unwrap();
    engine
        .mutate(|m| {
            for job in &mut m.files {
                job.status = JobStatus::Empty;
                job.duration = Some(1.0);
                job.processed_at = Some(now());
                job.analyzed_frames = 1;
                job.total_frames = 1;
            }
            Ok(())
        })
        .unwrap();
    let targets = engine
        .snapshot()
        .unwrap()
        .files
        .iter()
        .map(|f| RemovalTarget {
            file_id: f.id.clone(),
            fingerprint: f.fingerprint.clone(),
        })
        .collect();
    (dir, engine, targets)
}

#[test]
fn removal_requires_matching_confirmation_and_manual_empty_review() {
    let (_dir, engine, targets) = project(1);
    let path = engine.snapshot().unwrap().files[0].path.clone();
    for (mode, phrase, reviewed) in [
        (RemovalMode::Trash, "", true),
        (RemovalMode::Permanent, "永久删除 ", true),
        (RemovalMode::Permanent, "移入回收站", true),
        (RemovalMode::Trash, "移入回收站", false),
    ] {
        let result = engine.remove_files(targets.clone(), mode, phrase, reviewed);
        assert!(result.is_err() || result.unwrap().removed_ids.is_empty());
        assert_eq!(fs::read(&path).unwrap(), b"original");
    }
}

#[test]
fn permanent_removal_retains_output_directory_and_persists_status() {
    let (dir, engine, targets) = project(1);
    let root = dir.path().canonicalize().unwrap();
    let output = root.join("output/keep.mp4");
    fs::write(&output, b"keep this export").unwrap();
    let result = engine
        .remove_files(targets, RemovalMode::Permanent, "永久删除", true)
        .unwrap();
    assert_eq!(result.removed_ids.len(), 1);
    assert!(result.failures.is_empty());
    assert_eq!(result.snapshot.files[0].status, JobStatus::Deleted);
    assert!(!Path::new(&result.snapshot.files[0].path).exists());
    assert_eq!(fs::read(output).unwrap(), b"keep this export");
    assert!(
        result
            .snapshot
            .activity
            .iter()
            .any(|a| a.file_id.as_ref() == Some(&result.removed_ids[0])
                && a.message.contains("永久删除"))
    );
    let mut changed = result.snapshot.settings;
    changed.sample_fps = 3.0;
    engine.update_settings(changed).unwrap();
    assert_eq!(
        engine.snapshot().unwrap().files[0].status,
        JobStatus::Deleted
    );
    drop(engine);
    let reopened = Engine::new(&root.join("data"), None).unwrap();
    assert_eq!(
        reopened.snapshot().unwrap().files[0].status,
        JobStatus::Deleted
    );
}

#[test]
fn trash_failure_preserves_original_and_never_calls_permanent_removal() {
    let (_dir, engine, targets) = project(1);
    let path = engine.snapshot().unwrap().files[0].path.clone();
    let result = engine
        .remove_files_with(
            targets,
            RemovalMode::Trash,
            "移入回收站",
            true,
            |_, mode| {
                assert_eq!(mode, RemovalMode::Trash);
                Err("此 NAS 不支持系统回收站".into())
            },
        )
        .unwrap();
    assert!(result.removed_ids.is_empty());
    assert_eq!(result.failures.len(), 1);
    assert_eq!(result.snapshot.files[0].status, JobStatus::Empty);
    assert_eq!(fs::read(path).unwrap(), b"original");
    assert!(
        result
            .snapshot
            .activity
            .iter()
            .any(|a| a.level == "error" && a.message.contains("NAS"))
    );
}

#[test]
fn changed_source_does_not_prevent_later_files_from_being_removed() {
    let (_dir, engine, targets) = project(3);
    let paths: Vec<_> = engine
        .snapshot()
        .unwrap()
        .files
        .iter()
        .map(|f| f.path.clone())
        .collect();
    fs::write(&paths[1], b"replacement original").unwrap();
    let result = engine
        .remove_files(targets, RemovalMode::Permanent, "永久删除", true)
        .unwrap();
    assert_eq!(result.removed_ids.len(), 2);
    assert_eq!(result.failures.len(), 1);
    assert!(!Path::new(&paths[0]).exists());
    assert!(!Path::new(&paths[2]).exists());
    assert_eq!(fs::read(&paths[1]).unwrap(), b"replacement original");
}

#[test]
fn changed_confirmation_snapshot_and_duplicate_ids_cannot_delete_other_files() {
    let (_dir, engine, mut targets) = project(2);
    targets[0].fingerprint = "old confirmation snapshot".into();
    targets.push(targets[1].clone());
    let result = engine
        .remove_files(targets, RemovalMode::Permanent, "永久删除", true)
        .unwrap();
    assert_eq!(result.removed_ids.len(), 1);
    assert_eq!(result.failures.len(), 1);
    assert_eq!(result.snapshot.files[0].status, JobStatus::Empty);
    assert_eq!(result.snapshot.files[1].status, JobStatus::Deleted);
}

#[test]
fn unexported_or_invalid_analysis_is_rejected_before_filesystem_operation() {
    for status in [
        JobStatus::Ready,
        JobStatus::Queued,
        JobStatus::Failed,
        JobStatus::Exported,
    ] {
        let (_dir, engine, targets) = project(1);
        engine
            .mutate(|m| {
                m.files[0].status = status;
                Ok(())
            })
            .unwrap();
        let result = engine
            .remove_files_with(
                targets,
                RemovalMode::Permanent,
                "永久删除",
                true,
                |_, _| panic!("unsafe removal"),
            )
            .unwrap();
        assert_eq!(result.failures.len(), 1);
    }
    let (_dir, engine, targets) = project(1);
    engine
        .mutate(|m| {
            m.files[0].processed_at = None;
            Ok(())
        })
        .unwrap();
    assert_eq!(
        engine
            .remove_files_with(
                targets,
                RemovalMode::Trash,
                "移入回收站",
                true,
                |_, _| panic!("invalid analysis")
            )
            .unwrap()
            .failures
            .len(),
        1
    );
}

#[test]
fn exported_clip_is_revalidated_and_remains_previewable_after_removal() {
    let (dir, engine, targets) = project(1);
    let clip = dir.path().canonicalize().unwrap().join("output/clip.mp4");
    let settings = engine.snapshot().unwrap().settings;
    let ffmpeg = media::resolve_program(&settings.ffmpeg_path, "ffmpeg")
        .expect("FFmpeg required for media tests");
    assert!(
        std::process::Command::new(ffmpeg)
            .args([
                "-nostdin",
                "-v",
                "error",
                "-f",
                "lavfi",
                "-i",
                "color=c=black:s=64x64:r=10:d=1",
                "-c:v",
                "libx264"
            ])
            .arg(&clip)
            .status()
            .unwrap()
            .success()
    );
    engine
        .mutate(|m| {
            let job = &mut m.files[0];
            job.status = JobStatus::Exported;
            job.segments = vec![Segment {
                start: 0.0,
                end: 1.0,
                max_confidence: 0.9,
                observations: 1,
            }];
            job.outputs = vec![OutputClip {
                path: clip.to_string_lossy().into(),
                start: 0.0,
                end: 1.0,
                size: fs::metadata(&clip).unwrap().len(),
                duration: 1.0,
                verified: true,
                export_mode: ExportMode::Exact,
                source_start: None,
                source_end: None,
            }];
            Ok(())
        })
        .unwrap();
    let bytes = fs::read(&clip).unwrap();
    fs::write(&clip, b"broken export").unwrap();
    assert_eq!(
        engine
            .remove_files(targets.clone(), RemovalMode::Permanent, "永久删除", false)
            .unwrap()
            .failures
            .len(),
        1
    );
    assert!(Path::new(&engine.snapshot().unwrap().files[0].path).exists());
    fs::write(&clip, &bytes).unwrap();
    let result = engine
        .remove_files(targets, RemovalMode::Permanent, "永久删除", false)
        .unwrap();
    assert_eq!(result.removed_ids.len(), 1);
    assert_eq!(fs::read(&clip).unwrap(), bytes);
    assert!(engine.preview_path(clip.to_str().unwrap()).is_ok());
    assert!(engine.retry_file(&result.removed_ids[0]).is_err());
}

#[test]
fn quarantined_original_can_be_deleted_after_review_without_removing_exports() {
    let (_dir, engine, targets) = project(1);
    engine
        .quarantine_files(vec![targets[0].file_id.clone()], "移入隔离区")
        .unwrap();
    let quarantined = engine.state().unwrap().manifest.quarantine[&targets[0].file_id]
        .quarantine_path
        .clone();
    let result = engine
        .remove_files(targets, RemovalMode::Permanent, "永久删除", true)
        .unwrap();
    assert_eq!(result.removed_ids.len(), 1);
    assert!(!Path::new(&quarantined).exists());
    assert!(engine.state().unwrap().manifest.quarantine.is_empty());
}

#[test]
fn successful_trash_is_restored_only_when_same_original_is_scanned_again() {
    for quarantined in [false, true] {
        let (dir, engine, targets) = project(1);
        let id = targets[0].file_id.clone();
        if quarantined {
            engine
                .quarantine_files(vec![id.clone()], "移入隔离区")
                .unwrap();
        }
        let saved = dir.path().canonicalize().unwrap().join("test-trash.mp4");
        let result = engine
            .remove_files_with(
                targets,
                RemovalMode::Trash,
                "移入回收站",
                true,
                |path, _| fs::rename(path, &saved).map_err(|e| e.to_string()),
            )
            .unwrap();
        assert_eq!(result.snapshot.files[0].status, JobStatus::Trashed);
        let mut settings = result.snapshot.settings;
        settings.export_mode = ExportMode::Exact;
        engine.update_settings(settings).unwrap();
        assert_eq!(
            engine.scan_source().unwrap().files[0].status,
            JobStatus::Trashed
        );
        fs::rename(saved, &result.snapshot.files[0].path).unwrap();
        let snapshot = engine.scan_source().unwrap();
        assert_eq!(snapshot.files.len(), 1);
        assert_eq!(snapshot.files[0].id, id);
        assert_eq!(snapshot.files[0].status, JobStatus::Empty);
        assert_eq!(snapshot.files[0].analyzed_frames, 1);
        assert!(engine.state().unwrap().manifest.removals.is_empty());
        assert!(engine.state().unwrap().manifest.quarantine.is_empty());
    }
}

#[test]
fn replacement_at_deleted_path_keeps_the_deleted_record_and_registers_new_job() {
    let (_dir, engine, targets) = project(1);
    let result = engine
        .remove_files(targets, RemovalMode::Permanent, "永久删除", true)
        .unwrap();
    fs::write(&result.snapshot.files[0].path, b"different new video").unwrap();
    let snapshot = engine.scan_source().unwrap();
    assert_eq!(snapshot.files.len(), 2);
    assert!(
        snapshot
            .files
            .iter()
            .any(|f| f.status == JobStatus::Deleted)
    );
    assert!(
        snapshot
            .files
            .iter()
            .any(|f| f.status == JobStatus::Queued && f.id != result.removed_ids[0])
    );
}

#[test]
fn missing_durable_intent_prevents_removal() {
    let (dir, engine, targets) = project(1);
    let root = dir.path().canonicalize().unwrap();
    fs::rename(root.join("data"), root.join("data-backup")).unwrap();
    let result = engine
        .remove_files_with(
            targets,
            RemovalMode::Permanent,
            "永久删除",
            true,
            |_, _| panic!("cannot remove without journal"),
        )
        .unwrap();
    assert_eq!(result.failures.len(), 1);
    assert!(root.join("source/0.mp4").exists());
}

#[test]
fn uncertain_filesystem_failure_survives_reopen_and_prevents_retry() {
    for quarantined in [false, true] {
        let (dir, engine, targets) = project(1);
        let id = targets[0].file_id.clone();
        if quarantined {
            engine
                .quarantine_files(vec![id.clone()], "移入隔离区")
                .unwrap();
        }
        let root = dir.path().canonicalize().unwrap();
        let saved = root.join("test-trash.mp4");
        let result = engine
            .remove_files_with(
                targets.clone(),
                RemovalMode::Trash,
                "移入回收站",
                true,
                |path, _| {
                    fs::rename(path, &saved).unwrap();
                    Err("系统返回不确定结果".into())
                },
            )
            .unwrap();
        assert_eq!(result.snapshot.files[0].status, JobStatus::RemovalPending);
        assert_eq!(result.failures.len(), 1);
        drop(engine);
        let engine = Engine::new(&root.join("data"), None).unwrap();
        let snapshot = engine.snapshot().unwrap();
        assert_eq!(snapshot.files[0].status, JobStatus::RemovalPending);
        assert!(
            snapshot.files[0]
                .error
                .as_ref()
                .unwrap()
                .contains("上次原片删除结果")
        );
        assert_eq!(
            engine
                .remove_files_with(
                    targets,
                    RemovalMode::Permanent,
                    "永久删除",
                    true,
                    |_, _| panic!("must not retry uncertain operation")
                )
                .unwrap()
                .failures
                .len(),
            1
        );
        assert_eq!(fs::read(&saved).unwrap(), b"original");
        fs::rename(saved, &snapshot.files[0].path).unwrap();
        let restored = engine.scan_source().unwrap();
        assert_eq!(restored.files.len(), 1);
        assert_eq!(restored.files[0].id, id);
        assert_eq!(restored.files[0].status, JobStatus::Empty);
        assert!(engine.state().unwrap().manifest.removals.is_empty());
        assert!(engine.state().unwrap().manifest.quarantine.is_empty());
    }
}

#[test]
fn pause_stops_later_batch_removals() {
    let (_dir, engine, targets) = project(2);
    let result = engine
        .remove_files_with(
            targets,
            RemovalMode::Permanent,
            "永久删除",
            true,
            |path, _| {
                fs::remove_file(path).unwrap();
                engine.pause().unwrap();
                Ok(())
            },
        )
        .unwrap();
    assert_eq!(result.removed_ids.len(), 1);
    assert_eq!(result.failures.len(), 1);
    assert!(Path::new(&result.snapshot.files[1].path).exists());
    assert!(!result.snapshot.running);
}

#[test]
fn quarantined_deletion_rejects_a_record_pointing_at_another_source_file() {
    let (_dir, engine, mut targets) = project(2);
    engine
        .quarantine_files(vec![targets[0].file_id.clone()], "移入隔离区")
        .unwrap();
    let other = engine.snapshot().unwrap().files[1].clone();
    engine
        .mutate(|m| {
            m.quarantine
                .get_mut(&targets[0].file_id)
                .unwrap()
                .quarantine_path = other.path.clone();
            m.files[0].fingerprint = other.fingerprint.clone();
            Ok(())
        })
        .unwrap();
    targets[0].fingerprint = other.fingerprint;
    let result = engine
        .remove_files_with(
            vec![targets[0].clone()],
            RemovalMode::Permanent,
            "永久删除",
            true,
            |_, _| panic!("quarantine record must never target another source file"),
        )
        .unwrap();
    assert_eq!(result.failures.len(), 1);
    assert_eq!(fs::read(other.path).unwrap(), b"original");
}

#[test]
fn completion_save_failure_leaves_a_durable_pending_record() {
    let (dir, engine, targets) = project(1);
    let root = dir.path().canonicalize().unwrap();
    let result = engine
        .remove_files_with(
            targets,
            RemovalMode::Permanent,
            "永久删除",
            true,
            |path, _| {
                fs::remove_file(path).unwrap();
                fs::rename(root.join("data"), root.join("saved-data")).unwrap();
                Ok(())
            },
        )
        .unwrap();
    assert_eq!(result.snapshot.files[0].status, JobStatus::RemovalPending);
    assert_eq!(result.failures.len(), 1);
    drop(engine);
    let reopened = Engine::new(&root.join("saved-data"), None).unwrap();
    assert_eq!(
        reopened.snapshot().unwrap().files[0].status,
        JobStatus::RemovalPending
    );
    assert!(!root.join("source/0.mp4").exists());
}

#[test]
fn interrupted_removal_before_filesystem_action_recovers_the_unchanged_original() {
    for quarantined in [false, true] {
        let (dir, engine, targets) = project(1);
        let id = targets[0].file_id.clone();
        if quarantined {
            engine
                .quarantine_files(vec![id.clone()], "移入隔离区")
                .unwrap();
        }
        engine
            .mutate(|m| {
                let job = &mut m.files[0];
                let path = m
                    .quarantine
                    .get(&id)
                    .map(|q| q.quarantine_path.clone())
                    .unwrap_or_else(|| job.path.clone());
                m.removals.insert(
                    id.clone(),
                    RemovalRecord {
                        path,
                        mode: RemovalMode::Trash,
                        previous_status: JobStatus::Empty,
                        completed_at: None,
                    },
                );
                job.status = JobStatus::RemovalPending;
                Ok(())
            })
            .unwrap();
        drop(engine);
        let engine = Engine::new(&dir.path().canonicalize().unwrap().join("data"), None).unwrap();
        let snapshot = engine.snapshot().unwrap();
        assert_eq!(
            snapshot.files[0].status,
            if quarantined {
                JobStatus::Quarantined
            } else {
                JobStatus::Empty
            }
        );
        assert!(engine.state().unwrap().manifest.removals.is_empty());
        assert!(
            snapshot
                .activity
                .iter()
                .any(|a| a.file_id.as_ref() == Some(&id) && a.message.contains("原片仍在"))
        );
    }
}
