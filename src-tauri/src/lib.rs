mod commands;
mod desktop;
pub mod engine;
pub mod export;
pub mod intervals;
pub mod media;
pub mod models;
mod removal;
pub mod scanner;
pub mod store;

use std::sync::Arc;
use tauri::{Emitter, Manager};

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = app.path().app_data_dir()?;
            let detector = app.path().resource_dir()?.join("personcut-detector");
            let engine =
                engine::Engine::new(&data, Some(detector)).map_err(std::io::Error::other)?;
            let handle = app.handle().clone();
            app.manage(engine.clone());
            desktop::install(&handle)?;
            desktop::Desktop::update(&handle, &engine.snapshot().map_err(std::io::Error::other)?);
            engine.set_listener(Arc::new(move |snapshot| {
                desktop::Desktop::update(&handle, &snapshot);
                let _ = handle.emit("personcut:snapshot", snapshot);
            }));
            engine.start_watch();
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            desktop::get_desktop_event,
            commands::get_snapshot,
            commands::update_settings,
            commands::scan_source,
            commands::start_analysis,
            commands::pause_analysis,
            commands::retry_file,
            commands::export_files,
            commands::quarantine_files,
            commands::restore_files,
            commands::remove_files,
            commands::reveal_path,
            commands::preview_path
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 PersonCut，请检查应用安装和本地数据目录");
    app.run(|handle, event| match event {
        tauri::RunEvent::MenuEvent(event) => {
            desktop::Desktop::handle_menu(handle, event.id().as_ref())
        }
        tauri::RunEvent::ExitRequested { api, .. } => desktop::Desktop::request_exit(handle, api),
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == "main" => {
            api.prevent_close();
            if let Some(window) = handle.get_webview_window("main") {
                let _ = window.hide();
            }
        }
        #[cfg(target_os = "macos")]
        tauri::RunEvent::Reopen { .. } => desktop::show_window(handle),
        _ => {}
    });
}
