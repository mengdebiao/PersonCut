use crate::models::{FileJob, JobStatus};
use std::path::{Path, PathBuf};
use std::{
    fs,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

pub fn new_job(
    id: String,
    path: String,
    relative_path: String,
    size: u64,
    modified_at: String,
    fingerprint: String,
) -> FileJob {
    let name = Path::new(&path)
        .file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned();
    FileJob {
        id,
        path,
        relative_path,
        name,
        size,
        modified_at,
        status: JobStatus::Queued,
        duration: None,
        fps: None,
        width: None,
        height: None,
        segments: vec![],
        analyzed_frames: 0,
        total_frames: 0,
        analysis_seconds: 0.0,
        processed_at: None,
        error: None,
        outputs: vec![],
        previous_outputs: vec![],
        fingerprint,
    }
}

pub fn canonical_directory(path: &Path) -> Result<PathBuf, String> {
    reject_symlinks(path)?;
    let result = path
        .canonicalize()
        .map_err(|e| format!("无法访问目录 {}：{e}", path.display()))?;
    if !result.is_dir() {
        return Err("请选择存在的目录".into());
    }
    Ok(result)
}

pub fn validate_roots(source: &Path, output: &Path) -> Result<(PathBuf, PathBuf), String> {
    let source = canonical_directory(source)?;
    let output = canonical_directory(output)?;
    if source.starts_with(&output) || output.starts_with(&source) {
        return Err("原片目录和输出目录必须不同，且不能互相包含".into());
    }
    Ok((source, output))
}

pub fn reject_symlinks(path: &Path) -> Result<(), String> {
    if !path.is_absolute() {
        return Err("路径必须是绝对路径".into());
    }
    let mut part = PathBuf::new();
    for component in path.components() {
        if matches!(component, std::path::Component::ParentDir) {
            return Err("路径不能包含上级目录跳转".into());
        }
        part.push(component);
        if std::fs::symlink_metadata(&part)
            .map_err(|e| format!("路径不可访问 {}：{e}", part.display()))?
            .file_type()
            .is_symlink()
        {
            return Err(format!("不允许符号链接：{}", part.display()));
        }
    }
    Ok(())
}

pub fn fingerprint(path: &Path) -> Result<(u64, String, String), String> {
    reject_symlinks(path)?;
    let metadata =
        fs::metadata(path).map_err(|e| format!("无法读取原片 {}：{e}", path.display()))?;
    if !metadata.is_file() {
        return Err("原片不是普通文件".into());
    }
    let modified = metadata
        .modified()
        .map_err(|e| format!("无法读取修改时间：{e}"))?;
    let nanos = modified
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "文件修改时间无效")?
        .as_nanos();
    let date: chrono::DateTime<chrono::Utc> = modified.into();
    Ok((
        metadata.len(),
        date.to_rfc3339(),
        format!("{}:{nanos}", metadata.len()),
    ))
}

pub fn assert_fingerprint(job: &FileJob) -> Result<(), String> {
    if fingerprint(Path::new(&job.path))?.2 != job.fingerprint {
        return Err("原片已变化，请重新扫描和分析".into());
    }
    Ok(())
}

pub fn scan(
    source: &Path,
    stable_seconds: u64,
    mut progress: impl FnMut(usize),
) -> Result<Vec<FileJob>, String> {
    scan_cancellable(
        source,
        stable_seconds,
        &std::sync::atomic::AtomicBool::new(false),
        &mut progress,
    )
}
pub fn scan_cancellable(
    source: &Path,
    stable_seconds: u64,
    cancel: &std::sync::atomic::AtomicBool,
    mut progress: impl FnMut(usize),
) -> Result<Vec<FileJob>, String> {
    let source = canonical_directory(source)?;
    let mut dirs = vec![source.clone()];
    let mut files = Vec::new();
    while let Some(dir) = dirs.pop() {
        if cancel.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("扫描已暂停".into());
        }
        for entry in fs::read_dir(&dir)
            .map_err(|e| format!("无法扫描目录 {}，请检查 NAS 挂载：{e}", dir.display()))?
        {
            if cancel.load(std::sync::atomic::Ordering::SeqCst) {
                return Err("扫描已暂停".into());
            }
            let entry = entry.map_err(|e| format!("无法读取目录项：{e}"))?;
            let path = entry.path();
            let ty = entry
                .file_type()
                .map_err(|e| format!("无法读取文件类型：{e}"))?;
            if ty.is_symlink() {
                continue;
            }
            if ty.is_dir() {
                if entry.file_name() != ".personcut-quarantine" {
                    dirs.push(path);
                }
                continue;
            }
            if !ty.is_file() || !supported(&path) {
                continue;
            }
            let metadata = entry
                .metadata()
                .map_err(|e| format!("无法读取文件属性：{e}"))?;
            if metadata.len() == 0
                || SystemTime::now()
                    .duration_since(metadata.modified().map_err(|e| e.to_string())?)
                    .unwrap_or_default()
                    < Duration::from_secs(stable_seconds)
            {
                continue;
            }
            let (size, modified_at, fp) = fingerprint(&path)?;
            let relative = path
                .strip_prefix(&source)
                .map_err(|_| "文件不属于原片目录")?
                .to_string_lossy()
                .into_owned();
            files.push(new_job(
                uuid::Uuid::new_v4().to_string(),
                path.to_string_lossy().into_owned(),
                relative,
                size,
                modified_at,
                fp,
            ));
            progress(files.len());
        }
    }
    files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
    Ok(files)
}
fn supported(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase()
            .as_str(),
        "mp4"
            | "mov"
            | "m4v"
            | "mkv"
            | "avi"
            | "ts"
            | "mts"
            | "m2ts"
            | "dav"
            | "h264"
            | "h265"
            | "264"
            | "265"
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> PathBuf {
        let path = std::env::temp_dir().canonicalize().unwrap().join(format!(
            "personcut-path-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(path.join("source/nested")).unwrap();
        std::fs::create_dir_all(path.join("output")).unwrap();
        path
    }
    #[test]
    fn overlapping_roots_are_rejected() {
        let root = fixture();
        assert!(validate_roots(&root.join("source"), &root.join("source/nested")).is_err());
        assert!(validate_roots(&root.join("source"), &root.join("source")).is_err());
        assert!(validate_roots(&root.join("source/nested"), &root.join("source")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn separate_roots_are_accepted() {
        let root = fixture();
        assert!(validate_roots(&root.join("source"), &root.join("output")).is_ok());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn enumeration_skips_unstable_empty_and_quarantine_files() {
        let root = fixture();
        fs::write(root.join("source/a.mp4"), b"video").unwrap();
        fs::write(root.join("source/empty.mp4"), b"").unwrap();
        fs::create_dir(root.join("source/.personcut-quarantine")).unwrap();
        fs::write(
            root.join("source/.personcut-quarantine/hidden.mp4"),
            b"video",
        )
        .unwrap();
        assert!(scan(&root.join("source"), 120, |_| {}).unwrap().is_empty());
        let jobs = scan(&root.join("source"), 0, |_| {}).unwrap();
        assert_eq!(jobs.len(), 1);
        assert_eq!(jobs[0].relative_path, "a.mp4");
        fs::remove_dir_all(root).unwrap();
    }
    #[cfg(unix)]
    #[test]
    fn symlink_in_any_component_is_rejected() {
        let root = fixture();
        std::os::unix::fs::symlink(root.join("source"), root.join("alias")).unwrap();
        assert!(canonical_directory(&root.join("alias/nested")).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
