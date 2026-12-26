use crate::models::RemovalMode;
use std::{fs, path::Path};

pub fn remove_original(path: &Path, mode: RemovalMode) -> Result<(), String> {
    match mode {
        RemovalMode::Permanent => fs::remove_file(path).map_err(|e| format!("永久删除失败：{e}")),
        RemovalMode::Trash => move_to_system_trash(path),
    }
}

#[cfg(any(target_os = "macos", windows))]
fn move_to_system_trash(path: &Path) -> Result<(), String> {
    let mut context = trash::TrashContext::new();
    #[cfg(target_os = "macos")]
    {
        use trash::macos::{DeleteMethod, TrashContextExtMacos};
        // Foundation recycles only; Finder scripting can prompt to permanently
        // delete on unsupported volumes and needs extra automation permission.
        context.set_delete_method(DeleteMethod::NsFileManager);
    }
    context.delete(path).map_err(|e| format!("无法移入系统回收站：{e}。此磁盘或 NAS 可能不支持系统回收站；原片不会自动永久删除，请检查原位置，或重新选择隔离／永久删除。"))
}

#[cfg(not(any(target_os = "macos", windows)))]
fn move_to_system_trash(_path: &Path) -> Result<(), String> {
    Err("当前系统暂不支持移入系统回收站；原片已保留，可选择隔离。".into())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;
    #[test]
    #[ignore = "Uses system Trash with a unique temporary fixture only"]
    fn system_trash_preserves_temporary_file_bytes_and_allows_manual_restore() {
        let dir = tempfile::tempdir().unwrap();
        let name = format!("personcut-trash-test-{}.mp4", uuid::Uuid::new_v4());
        let path = dir.path().join(&name);
        fs::write(&path, b"temporary test video").unwrap();
        remove_original(&path, RemovalMode::Trash).unwrap();
        assert!(!path.exists());
        let trashed = std::path::PathBuf::from(std::env::var_os("HOME").unwrap())
            .join(".Trash")
            .join(name);
        assert_eq!(fs::read(&trashed).unwrap(), b"temporary test video");
        fs::rename(&trashed, &path).unwrap();
        assert_eq!(fs::read(path).unwrap(), b"temporary test video");
    }
}
