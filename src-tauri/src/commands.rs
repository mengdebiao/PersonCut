use crate::{
    engine::Engine,
    models::{RemovalMode, RemovalResult, RemovalTarget, Settings, Snapshot},
};
use std::{path::PathBuf, sync::Arc};
use tauri::{Manager, State};

#[tauri::command]
pub fn get_snapshot(engine: State<'_, Arc<Engine>>) -> Result<Snapshot, String> {
    engine.snapshot()
}
#[tauri::command]
pub fn update_settings(
    engine: State<'_, Arc<Engine>>,
    settings: Settings,
) -> Result<Snapshot, String> {
    engine.update_settings(settings)
}
#[tauri::command]
pub async fn scan_source(engine: State<'_, Arc<Engine>>) -> Result<Snapshot, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.scan_source())
        .await
        .map_err(|e| format!("扫描任务异常：{e}"))?
}
#[tauri::command]
pub fn start_analysis(
    engine: State<'_, Arc<Engine>>,
    file_ids: Option<Vec<String>>,
) -> Result<Snapshot, String> {
    engine.start_analysis(file_ids)
}
#[tauri::command]
pub fn pause_analysis(engine: State<'_, Arc<Engine>>) -> Result<Snapshot, String> {
    engine.pause()
}
#[tauri::command]
pub fn retry_file(engine: State<'_, Arc<Engine>>, file_id: String) -> Result<Snapshot, String> {
    engine.retry_file(&file_id)
}
#[tauri::command]
pub fn export_files(
    engine: State<'_, Arc<Engine>>,
    file_ids: Vec<String>,
) -> Result<Snapshot, String> {
    engine.export_files(file_ids)
}
#[tauri::command]
pub async fn quarantine_files(
    engine: State<'_, Arc<Engine>>,
    file_ids: Vec<String>,
    confirmation: String,
) -> Result<Snapshot, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.quarantine_files(file_ids, &confirmation))
        .await
        .map_err(|e| format!("隔离任务异常：{e}"))?
}
#[tauri::command]
pub async fn restore_files(
    engine: State<'_, Arc<Engine>>,
    file_ids: Vec<String>,
) -> Result<Snapshot, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || engine.restore_files(file_ids))
        .await
        .map_err(|e| format!("恢复任务异常：{e}"))?
}
#[tauri::command]
pub async fn remove_files(
    engine: State<'_, Arc<Engine>>,
    targets: Vec<RemovalTarget>,
    mode: RemovalMode,
    confirmation: String,
    reviewed_empty: bool,
) -> Result<RemovalResult, String> {
    let engine = engine.inner().clone();
    tauri::async_runtime::spawn_blocking(move || {
        engine.remove_files(targets, mode, &confirmation, reviewed_empty)
    })
    .await
    .map_err(|e| format!("原片删除任务异常：{e}"))?
}
#[tauri::command]
pub fn preview_path(
    app: tauri::AppHandle,
    engine: State<'_, Arc<Engine>>,
    path: String,
) -> Result<String, String> {
    let authorized = engine.preview_path(&path)?;
    app.asset_protocol_scope()
        .allow_file(&authorized)
        .map_err(|e| format!("无法授权本地预览：{e}"))?;
    Ok(authorized.to_string_lossy().into_owned())
}
#[tauri::command]
pub fn reveal_path(engine: State<'_, Arc<Engine>>, path: String) -> Result<(), String> {
    open_registered_path(&engine, &path)
}

pub(crate) fn open_registered_path(engine: &Engine, path: &str) -> Result<(), String> {
    let authorized: PathBuf = engine.reveal_path(path)?;
    let mut command = std::process::Command::new("/usr/bin/open");
    if authorized.is_file() {
        command.arg("-R");
    }
    if !command
        .arg(authorized)
        .status()
        .map_err(|e| format!("无法打开 Finder：{e}"))?
        .success()
    {
        return Err("Finder 无法打开该路径，请检查 NAS 挂载".into());
    }
    Ok(())
}
