use crate::{
    engine::Engine,
    models::{JobStatus, Snapshot},
};
use serde::Serialize;
use std::sync::{
    Arc, Mutex,
    atomic::{AtomicBool, Ordering},
};
use tauri::{
    AppHandle, Emitter, Manager,
    menu::{AboutMetadata, Menu, MenuItem as NativeMenuItem, PredefinedMenuItem, Submenu},
    tray::TrayIconBuilder,
};

type MenuItem = NativeMenuItem<tauri::Wry>;

const EVENT: &str = "personcut:desktop";

#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesktopEvent {
    sequence: u64,
    page: Option<String>,
    notice: Option<String>,
    error: Option<String>,
}

#[derive(Clone, PartialEq, Eq, Debug)]
struct MenuState {
    status: String,
    detail: String,
    scan: bool,
    start: bool,
    pause: bool,
    directories: bool,
}

impl MenuState {
    fn from_snapshot(snapshot: &Snapshot) -> Self {
        let queued = snapshot
            .files
            .iter()
            .filter(|file| matches!(file.status, JobStatus::Queued | JobStatus::Failed))
            .count();
        let configured =
            !snapshot.settings.source_dir.is_empty() && !snapshot.settings.output_dir.is_empty();
        let tools = snapshot.system.ffmpeg_available
            && snapshot.system.ffprobe_available
            && snapshot.system.detector_available;
        let active = snapshot.running || snapshot.scanning;
        let status = if snapshot.scanning {
            "正在扫描录像…".into()
        } else if snapshot.running {
            if snapshot
                .files
                .iter()
                .any(|file| file.status == JobStatus::Exporting)
            {
                "正在导出片段…"
            } else {
                "正在分析录像…"
            }
            .into()
        } else if !configured {
            "请先设置录像目录".into()
        } else if !tools {
            "检测工具尚未就绪".into()
        } else if queued > 0 {
            format!("有 {queued} 个录像待分析")
        } else {
            "已就绪".into()
        };
        Self {
            status,
            detail: format!(
                "{} 个录像 · {} 个已分析 · {queued} 个待分析",
                snapshot.files.len(),
                snapshot.stats.analyzed_files
            ),
            scan: configured && !active,
            start: configured && tools && !active && queued > 0,
            pause: active,
            directories: configured,
        }
    }
}

struct TaskItems {
    scan: MenuItem,
    start: MenuItem,
    pause: MenuItem,
    source: MenuItem,
    output: MenuItem,
}
impl TaskItems {
    fn new(app: &AppHandle, prefix: &str, shortcuts: bool) -> tauri::Result<Self> {
        Ok(Self {
            scan: item(
                app,
                prefix,
                "scan",
                "扫描录像目录",
                shortcuts.then_some("CmdOrCtrl+R"),
            )?,
            start: item(
                app,
                prefix,
                "start",
                "分析全部待处理录像",
                shortcuts.then_some("CmdOrCtrl+Shift+Enter"),
            )?,
            pause: item(
                app,
                prefix,
                "pause",
                "暂停当前处理",
                shortcuts.then_some("CmdOrCtrl+Shift+P"),
            )?,
            source: item(app, prefix, "source", "在 Finder 打开原片目录", None)?,
            output: item(app, prefix, "output", "在 Finder 打开片段目录", None)?,
        })
    }
    fn update(&self, state: &MenuState) {
        for (item, enabled) in [
            (&self.scan, state.scan),
            (&self.start, state.start),
            (&self.pause, state.pause),
            (&self.source, state.directories),
            (&self.output, state.directories),
        ] {
            let _ = item.set_enabled(enabled);
        }
    }
}

pub struct Desktop {
    status: MenuItem,
    detail: MenuItem,
    tasks: [TaskItems; 2],
    last_state: Mutex<Option<MenuState>>,
    last_event: Mutex<DesktopEvent>,
    quitting: AtomicBool,
    exit_ready: AtomicBool,
}

fn item(
    app: &AppHandle,
    prefix: &str,
    action: &str,
    label: &str,
    shortcut: Option<&str>,
) -> tauri::Result<MenuItem> {
    MenuItem::with_id(app, format!("{prefix}.{action}"), label, true, shortcut)
}

pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let native = TaskItems::new(app, "app", true)?;
    let tray = TaskItems::new(app, "tray", false)?;
    let settings = item(app, "app", "settings", "设置…", Some("CmdOrCtrl+,"))?;
    let application = Submenu::with_items(
        app,
        "PersonCut",
        true,
        &[
            &PredefinedMenuItem::about(
                app,
                Some("关于 PersonCut"),
                Some(AboutMetadata {
                    name: Some("PersonCut".into()),
                    version: Some(app.package_info().version.to_string()),
                    copyright: Some("留住重要时刻 · 本地录像整理".into()),
                    icon: Some(tauri::include_image!("./icons/icon.png")),
                    ..Default::default()
                }),
            )?,
            &PredefinedMenuItem::separator(app)?,
            &settings,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::services(app, Some("服务"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::hide(app, Some("隐藏 PersonCut"))?,
            &PredefinedMenuItem::hide_others(app, Some("隐藏其他应用"))?,
            &PredefinedMenuItem::show_all(app, Some("显示全部"))?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "app", "quit", "退出 PersonCut", Some("CmdOrCtrl+Q"))?,
        ],
    )?;
    let processing = Submenu::with_items(
        app,
        "处理",
        true,
        &[
            &native.scan,
            &native.start,
            &native.pause,
            &PredefinedMenuItem::separator(app)?,
            &native.source,
            &native.output,
        ],
    )?;
    let editing = Submenu::with_items(
        app,
        "编辑",
        true,
        &[
            &PredefinedMenuItem::undo(app, Some("撤销"))?,
            &PredefinedMenuItem::redo(app, Some("重做"))?,
            &PredefinedMenuItem::separator(app)?,
            &PredefinedMenuItem::cut(app, Some("剪切"))?,
            &PredefinedMenuItem::copy(app, Some("复制"))?,
            &PredefinedMenuItem::paste(app, Some("粘贴"))?,
            &PredefinedMenuItem::select_all(app, Some("全选"))?,
        ],
    )?;
    let viewing = Submenu::with_items(
        app,
        "显示",
        true,
        &[
            &item(app, "app", "library", "录像库", Some("CmdOrCtrl+1"))?,
            &item(app, "app", "activity", "活动记录", Some("CmdOrCtrl+2"))?,
        ],
    )?;
    let windows = Submenu::with_items(
        app,
        "窗口",
        true,
        &[
            &item(app, "app", "open", "打开主窗口", Some("CmdOrCtrl+0"))?,
            &item(app, "app", "menu", "菜单栏操作", Some("CmdOrCtrl+Shift+M"))?,
            &PredefinedMenuItem::minimize(app, Some("最小化"))?,
            &PredefinedMenuItem::maximize(app, Some("缩放"))?,
            &item(
                app,
                "app",
                "close",
                "关闭窗口（保留后台处理）",
                Some("CmdOrCtrl+W"),
            )?,
        ],
    )?;
    windows.set_as_windows_menu_for_nsapp()?;
    app.set_menu(Menu::with_items(
        app,
        &[&application, &processing, &editing, &viewing, &windows],
    )?)?;

    let status = MenuItem::with_id(app, "tray.status", "PersonCut", false, None::<&str>)?;
    let detail = MenuItem::with_id(app, "tray.detail", "正在读取录像清单…", false, None::<&str>)?;
    let menu = Menu::with_items(
        app,
        &[
            &status,
            &detail,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "tray", "open", "打开主窗口", None)?,
            &PredefinedMenuItem::separator(app)?,
            &tray.scan,
            &tray.start,
            &tray.pause,
            &PredefinedMenuItem::separator(app)?,
            &tray.source,
            &tray.output,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "tray", "settings", "处理设置…", None)?,
            &item(app, "tray", "activity", "活动记录", None)?,
            &PredefinedMenuItem::separator(app)?,
            &item(app, "tray", "quit", "退出 PersonCut", None)?,
        ],
    )?;
    TrayIconBuilder::with_id("personcut")
        .icon_templated(tauri::include_image!("./icons/tray-icon.png"))
        .tooltip("PersonCut · 本地录像整理")
        .menu(&menu)
        .show_menu_on_left_click(true)
        .build(app)?;
    app.manage(Desktop {
        status,
        detail,
        tasks: [native, tray],
        last_state: Mutex::new(None),
        last_event: Mutex::new(DesktopEvent::default()),
        quitting: AtomicBool::new(false),
        exit_ready: AtomicBool::new(false),
    });
    Ok(())
}

pub fn show_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = app.show();
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

impl Desktop {
    pub fn update(app: &AppHandle, snapshot: &Snapshot) {
        let state = MenuState::from_snapshot(snapshot);
        let desktop = app.state::<Self>();
        if let Ok(mut previous) = desktop.last_state.lock() {
            if previous.as_ref() == Some(&state) {
                return;
            }
            *previous = Some(state.clone());
        }
        let handle = app.clone();
        // Never wait on the UI thread from the engine's serialized snapshot listener.
        let _ = app.run_on_main_thread(move || {
            let desktop = handle.state::<Self>();
            if desktop.quitting.load(Ordering::SeqCst) {
                return;
            }
            let _ = desktop
                .status
                .set_text(format!("PersonCut · {}", state.status));
            let _ = desktop.detail.set_text(&state.detail);
            for tasks in &desktop.tasks {
                tasks.update(&state);
            }
            if let Some(tray) = handle.tray_by_id("personcut") {
                let _ = tray.set_tooltip(Some(format!("PersonCut · {}", state.status)));
            }
        });
    }

    fn publish(app: &AppHandle, page: Option<&str>, notice: Option<String>, error: Option<String>) {
        let desktop = app.state::<Self>();
        if let Ok(mut event) = desktop.last_event.lock() {
            *event = DesktopEvent {
                sequence: event.sequence + 1,
                page: page.map(str::to_owned),
                notice,
                error,
            };
            let _ = app.emit_to("main", EVENT, event.clone());
        }
    }

    pub fn handle_menu(app: &AppHandle, id: &str) {
        let Some((prefix, action)) = id.split_once('.') else {
            return;
        };
        if !matches!(prefix, "app" | "tray") || app.state::<Self>().quitting.load(Ordering::SeqCst)
        {
            return;
        }
        match action {
            "open" => show_window(app),
            "menu" => {
                if let Some(tray) = app.tray_by_id("personcut") {
                    let _ = tray.show_menu();
                }
            }
            "library" | "settings" | "activity" => {
                Self::publish(app, Some(action), None, None);
                show_window(app);
            }
            "close" => {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
            }
            "quit" => app.exit(0),
            "scan" | "start" | "pause" | "source" | "output" => {
                let app = app.clone();
                let action = action.to_owned();
                tauri::async_runtime::spawn_blocking(move || {
                    let engine = app.state::<Arc<Engine>>();
                    let result: Result<&str, String> = (|| {
                        if app.state::<Self>().quitting.load(Ordering::SeqCst) {
                            return Ok("");
                        }
                        match action.as_str() {
                            "scan" => {
                                engine.scan_source()?;
                                Ok("录像目录扫描完成。")
                            }
                            "start" => {
                                engine.start_analysis(None)?;
                                Ok("已开始分析全部待处理录像。")
                            }
                            "pause" => {
                                engine.pause()?;
                                Ok("已请求暂停，正在结束当前任务。")
                            }
                            _ => {
                                let settings = engine.snapshot()?.settings;
                                let path = if action == "source" {
                                    settings.source_dir
                                } else {
                                    settings.output_dir
                                };
                                crate::commands::open_registered_path(&engine, &path)?;
                                Ok("")
                            }
                        }
                    })();
                    if app.state::<Self>().quitting.load(Ordering::SeqCst) {
                        return;
                    }
                    match result {
                        Ok("") => {}
                        Ok(message) => Self::publish(&app, None, Some(message.into()), None),
                        Err(error) => {
                            Self::publish(&app, None, None, Some(error));
                            show_window(&app);
                        }
                    }
                });
            }
            _ => {}
        }
    }

    pub fn request_exit(app: &AppHandle, api: tauri::ExitRequestApi) {
        let desktop = app.state::<Self>();
        if desktop.exit_ready.load(Ordering::SeqCst) {
            return;
        }
        api.prevent_exit();
        if desktop.quitting.swap(true, Ordering::SeqCst) {
            return;
        }
        let _ = desktop.status.set_text("PersonCut · 正在停止任务并退出…");
        for tasks in &desktop.tasks {
            for item in [
                &tasks.scan,
                &tasks.start,
                &tasks.pause,
                &tasks.source,
                &tasks.output,
            ] {
                let _ = item.set_enabled(false);
            }
        }
        let handle = app.clone();
        tauri::async_runtime::spawn_blocking(move || {
            handle.state::<Arc<Engine>>().shutdown();
            handle
                .state::<Self>()
                .exit_ready
                .store(true, Ordering::SeqCst);
            handle.exit(0);
        });
    }
}

#[tauri::command]
pub fn get_desktop_event(desktop: tauri::State<'_, Desktop>) -> Result<DesktopEvent, String> {
    desktop
        .last_event
        .lock()
        .map(|event| event.clone())
        .map_err(|_| "无法读取菜单操作".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn snapshot() -> Snapshot {
        Engine::new(tempfile::tempdir().unwrap().path(), None)
            .unwrap()
            .snapshot()
            .unwrap()
    }
    #[test]
    fn unconfigured_menu_disables_processing_and_directories() {
        let state = MenuState::from_snapshot(&snapshot());
        assert_eq!(state.status, "请先设置录像目录");
        assert!(!state.scan && !state.start && !state.pause && !state.directories);
    }
    #[test]
    fn missing_tools_allow_scanning_but_not_analysis() {
        let mut snapshot = snapshot();
        snapshot.settings.source_dir = "/录像".into();
        snapshot.settings.output_dir = "/片段".into();
        snapshot.system.detector_available = false;
        let state = MenuState::from_snapshot(&snapshot);
        assert_eq!(state.status, "检测工具尚未就绪");
        assert!(state.scan && state.directories);
        assert!(!state.start && !state.pause);
    }
    #[test]
    fn scanning_and_running_only_allow_pause() {
        let mut snapshot = snapshot();
        snapshot.settings.source_dir = "/录像".into();
        snapshot.settings.output_dir = "/片段".into();
        snapshot.scanning = true;
        let state = MenuState::from_snapshot(&snapshot);
        assert_eq!(state.status, "正在扫描录像…");
        assert!(state.pause && !state.scan && !state.start);
        snapshot.scanning = false;
        snapshot.running = true;
        assert_eq!(MenuState::from_snapshot(&snapshot).status, "正在分析录像…");
    }

    #[test]
    fn queued_and_failed_files_can_start_but_completed_files_cannot() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        std::fs::write(root.join("录像.mp4"), b"fixture").unwrap();
        let mut snapshot = snapshot();
        snapshot.settings.source_dir = "/录像".into();
        snapshot.settings.output_dir = "/片段".into();
        snapshot.system.ffmpeg_available = true;
        snapshot.system.ffprobe_available = true;
        snapshot.system.detector_available = true;
        snapshot.files =
            crate::scanner::scan_cancellable(&root, 0, &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(snapshot.files.len(), 1);
        for status in [JobStatus::Queued, JobStatus::Failed] {
            snapshot.files[0].status = status;
            let state = MenuState::from_snapshot(&snapshot);
            assert!(state.start && state.scan && !state.pause);
            assert_eq!(state.status, "有 1 个录像待分析");
        }
        for status in [
            JobStatus::Ready,
            JobStatus::Empty,
            JobStatus::Exported,
            JobStatus::Quarantined,
        ] {
            snapshot.files[0].status = status;
            let state = MenuState::from_snapshot(&snapshot);
            assert!(!state.start);
            assert_eq!(state.status, "已就绪");
        }
        snapshot.files[0].status = JobStatus::Exporting;
        snapshot.running = true;
        let state = MenuState::from_snapshot(&snapshot);
        assert_eq!(state.status, "正在导出片段…");
        assert!(state.pause && !state.start && !state.scan);
    }
}
