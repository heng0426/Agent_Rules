use crate::models::{AppConfig, AppError, SyncStateStore};
use crate::paths::default_canonical_path;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

const CONFIG_FILE: &str = "config.json";
const STATE_FILE: &str = "state.json";

pub fn config_path(data_dir: &Path) -> PathBuf {
    data_dir.join(CONFIG_FILE)
}

pub fn state_path(data_dir: &Path) -> PathBuf {
    data_dir.join(STATE_FILE)
}

/// Atomically write bytes via a same-directory temporary file + `sync_all` + rename.
/// Creates parent directories when `create_parents` is true.
pub fn atomic_write_bytes(
    path: &Path,
    bytes: &[u8],
    create_parents: bool,
) -> Result<(), AppError> {
    let parent = path
        .parent()
        .ok_or_else(|| AppError::Path(format!("目标路径缺少父目录: {}", path.display())))?;

    if !parent.exists() {
        if create_parents {
            fs::create_dir_all(parent).map_err(|e| {
                AppError::Io(format!("创建目录 {} 失败: {}", parent.display(), e))
            })?;
        } else {
            return Err(AppError::Io(format!(
                "父目录不存在: {}",
                parent.display()
            )));
        }
    }

    let tmp_name = format!(".agent-rules.tmp.{}", Uuid::new_v4().simple());
    let tmp_path = parent.join(tmp_name);

    let write_res = (|| -> Result<(), std::io::Error> {
        let mut f = File::create(&tmp_path)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        Ok(())
    })();

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(AppError::Io(format!(
            "写入临时文件 {} 失败: {}",
            tmp_path.display(),
            err
        )));
    }

    // Retry briefly on transient Windows AV/editor locks during atomic replace.
    let mut last_err = None;
    for attempt in 0..3 {
        match fs::rename(&tmp_path, path) {
            Ok(()) => return Ok(()),
            Err(err) => {
                last_err = Some(err);
                if attempt < 2 {
                    thread::sleep(Duration::from_millis(45));
                }
            }
        }
    }

    let _ = fs::remove_file(&tmp_path);
    Err(AppError::Io(format!(
        "原子替换文件 {} 失败（文件可能正被占用或只读）: {}",
        path.display(),
        last_err.map(|e| e.to_string()).unwrap_or_default()
    )))
}

pub fn load_config(data_dir: &Path) -> Result<AppConfig, AppError> {
    let path = config_path(data_dir);
    if !path.exists() {
        let canonical = default_canonical_path(data_dir);
        return Ok(AppConfig::with_default_canonical(
            canonical.to_string_lossy().to_string(),
        ));
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| AppError::Io(format!("读取配置文件失败: {}", e)))?;
    let cfg: AppConfig = serde_json::from_str(&raw)?;
    Ok(cfg)
}

pub fn save_config(data_dir: &Path, config: &AppConfig) -> Result<(), AppError> {
    let path = config_path(data_dir);
    let json = serde_json::to_string_pretty(config)?;
    atomic_write_bytes(&path, json.as_bytes(), true)
}

pub fn load_state(data_dir: &Path) -> Result<SyncStateStore, AppError> {
    let path = state_path(data_dir);
    if !path.exists() {
        return Ok(SyncStateStore::default());
    }
    let raw = fs::read_to_string(&path)
        .map_err(|e| AppError::Io(format!("读取同步基线失败: {}", e)))?;
    let store: SyncStateStore = serde_json::from_str(&raw)?;
    Ok(store)
}

pub fn save_state(data_dir: &Path, store: &SyncStateStore) -> Result<(), AppError> {
    let path = state_path(data_dir);
    let json = serde_json::to_string_pretty(store)?;
    atomic_write_bytes(&path, json.as_bytes(), true)
}
