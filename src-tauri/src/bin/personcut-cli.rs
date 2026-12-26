use personcut_lib::{
    engine::Engine,
    models::{ExportMode, JobStatus},
};
use std::{collections::BTreeMap, path::PathBuf};

fn execute() -> Result<(), String> {
    let mut options = BTreeMap::new();
    let mut positional = Vec::new();
    let mut file_ids = Vec::new();
    let mut args = std::env::args().skip(1);
    while let Some(arg) = args.next() {
        if matches!(arg.as_str(), "--help" | "-h") {
            println!(
                "PersonCut CLI\n用法：personcut-cli [选项] scan|analyze|export|quarantine|restore|status [文件ID…]\n选项：--data-dir 目录 --source 原片目录 --output 输出目录\n      --stable-seconds 秒 --sample-fps 帧率 --confidence 置信度\n      --pre-roll 秒 --post-roll 秒 --merge-gap 秒 --export-mode fast|exact\n      --analysis-workers 1|2\n      --ffmpeg 路径 --ffprobe 路径 --detector 路径\n隔离无人文件必须：--confirmation 移入隔离区\nCLI 操作保留原片或移入可恢复隔离区；删除原片请在桌面应用中二次确认。"
            );
            return Ok(());
        }
        if arg.starts_with("--") {
            let value = args.next().ok_or_else(|| format!("选项缺少值：{arg}"))?;
            if arg == "--file-id" {
                file_ids.push(value);
            } else {
                options.insert(arg, value);
            }
        } else {
            positional.push(arg);
        }
    }
    for key in options.keys() {
        if ![
            "--data-dir",
            "--source",
            "--output",
            "--stable-seconds",
            "--sample-fps",
            "--confidence",
            "--pre-roll",
            "--post-roll",
            "--merge-gap",
            "--export-mode",
            "--analysis-workers",
            "--ffmpeg",
            "--ffprobe",
            "--detector",
            "--confirmation",
        ]
        .contains(&key.as_str())
        {
            return Err(format!("未知选项：{key}"));
        }
    }
    let command = positional.first().map(String::as_str).ok_or(
        "请指定 scan、analyze、export、quarantine、restore 或 status；使用 --help 查看用法",
    )?;
    let home = std::env::var_os("HOME").ok_or("无法找到用户目录，请指定 --data-dir")?;
    let data = options
        .get("--data-dir")
        .map(PathBuf::from)
        .unwrap_or_else(|| {
            PathBuf::from(home).join("Library/Application Support/io.personcut.desktop")
        });
    let engine = Engine::new(&data, options.get("--detector").map(PathBuf::from))?;
    let mut settings = engine.snapshot()?.settings;
    let before = settings.clone();
    if let Some(value) = options.get("--source") {
        settings.source_dir = value.clone();
    }
    if let Some(value) = options.get("--output") {
        settings.output_dir = value.clone();
    }
    if let Some(value) = options.get("--ffmpeg") {
        settings.ffmpeg_path = Some(value.clone());
    }
    if let Some(value) = options.get("--ffprobe") {
        settings.ffprobe_path = Some(value.clone());
    }
    if let Some(value) = options.get("--export-mode") {
        settings.export_mode = match value.as_str() {
            "fast" => ExportMode::Fast,
            "exact" => ExportMode::Exact,
            _ => return Err("导出模式应为 fast 或 exact".into()),
        };
    }
    if let Some(value) = options.get("--analysis-workers") {
        settings.analysis_workers = value.parse().map_err(|_| "同时分析的录像数量应为 1 或 2")?;
    }
    for (flag, target) in [
        ("--sample-fps", &mut settings.sample_fps),
        ("--confidence", &mut settings.confidence),
        ("--pre-roll", &mut settings.pre_roll),
        ("--post-roll", &mut settings.post_roll),
        ("--merge-gap", &mut settings.merge_gap),
    ] {
        if let Some(value) = options.get(flag) {
            *target = value.parse().map_err(|_| format!("数值无效：{flag}"))?;
        }
    }
    if let Some(value) = options.get("--stable-seconds") {
        settings.stable_seconds = value.parse().map_err(|_| "稳定时间无效")?;
    }
    if settings != before {
        engine.update_settings(settings)?;
    }
    let mut ids = file_ids;
    ids.extend(positional.iter().skip(1).cloned());
    ids.sort();
    ids.dedup();
    let snapshot = match command {
        "status" => engine.snapshot()?,
        "scan" => engine.scan_source()?,
        "analyze" => {
            engine.start_analysis((!ids.is_empty()).then_some(ids.clone()))?;
            engine.wait_idle();
            engine.snapshot()?
        }
        "export" => {
            if ids.is_empty() {
                ids = engine
                    .snapshot()?
                    .files
                    .iter()
                    .filter(|f| matches!(f.status, JobStatus::Ready | JobStatus::Exported))
                    .map(|f| f.id.clone())
                    .collect();
            }
            engine.export_files(ids.clone())?;
            engine.wait_idle();
            engine.snapshot()?
        }
        "quarantine" => {
            if ids.is_empty() {
                return Err("隔离必须明确指定文件 ID".into());
            }
            engine.quarantine_files(
                ids.clone(),
                options
                    .get("--confirmation")
                    .map(String::as_str)
                    .unwrap_or(""),
            )?
        }
        "restore" => {
            if ids.is_empty() {
                ids = engine
                    .snapshot()?
                    .files
                    .iter()
                    .filter(|f| f.status == JobStatus::Quarantined)
                    .map(|f| f.id.clone())
                    .collect();
            }
            engine.restore_files(ids.clone())?
        }
        _ => return Err(format!("未知命令：{command}")),
    };
    println!(
        "{}",
        serde_json::to_string_pretty(&snapshot).map_err(|e| e.to_string())?
    );
    if matches!(command, "analyze" | "export")
        && snapshot
            .files
            .iter()
            .any(|f| f.status == JobStatus::Failed && (ids.is_empty() || ids.contains(&f.id)))
    {
        eprintln!("部分文件处理失败，详情见 JSON 中 error；其余文件已继续处理，原片已保留");
    }
    Ok(())
}
fn main() {
    if let Err(error) = execute() {
        eprintln!("错误：{error}");
        std::process::exit(1);
    }
}
