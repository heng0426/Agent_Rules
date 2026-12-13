use crate::models::{AppError, BackupEntry};
use crate::paths::sanitize_scope_dir;
use crate::storage::atomic_write_bytes;
use chrono::{DateTime, Local, NaiveDateTime, TimeZone};
use std::fs;
use std::path::{Path, PathBuf};
use uuid::Uuid;

pub const BACKUP_KEEP_LIMIT: usize = 20;
pub const CANONICAL_SCOPE_ID: &str = "_canonical";

fn scope_backup_dir(data_dir: &Path, scope_id: &str) -> PathBuf {
    data_dir.join("backups").join(sanitize_scope_dir(scope_id))
}

fn sanitize_action(action: &str) -> String {
    let cleaned: String = action
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(32)
        .collect();
    if cleaned.is_empty() {
        "backup".to_string()
    } else {
        cleaned
    }
}

fn validate_backup_id(backup_id: &str) -> Result<(), AppError> {
    if backup_id.is_empty()
        || backup_id.contains('/')
        || backup_id.contains('\\')
        || backup_id.contains("..")
        || backup_id.contains('\0')
    {
        return Err(AppError::Validation("无效的快照标识".to_string()));
    }
    Ok(())
}

fn parse_entry(scope_id: &str, path: &Path) -> Option<BackupEntry> {
    let stem = path.file_stem()?.to_string_lossy().to_string();
    let meta = fs::metadata(path).ok()?;
    let parts: Vec<&str> = stem.splitn(3, "__").collect();
    let (created_at, action) = if parts.len() == 3 {
        let ts = NaiveDateTime::parse_from_str(parts[0], "%Y%m%d_%H%M%S_%3f")
            .ok()
            .and_then(|ndt| Local.from_local_datetime(&ndt).single())
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_else(|| parts[0].to_string());
        (ts, parts[2].to_string())
    } else {
        let modified = meta
            .modified()
            .ok()
            .map(|t| DateTime::<Local>::from(t).to_rfc3339())
            .unwrap_or_default();
        (modified, "backup".to_string())
    };

    Some(BackupEntry {
        id: stem,
        scope_id: scope_id.to_string(),
        created_at,
        action,
        size: meta.len(),
        path: path.to_string_lossy().to_string(),
    })
}

/// Save raw bytes as a rolling backup and prune older snapshots beyond `BACKUP_KEEP_LIMIT`.
pub fn create_backup(
    data_dir: &Path,
    scope_id: &str,
    action: &str,
    raw_bytes: &[u8],
) -> Result<BackupEntry, AppError> {
    let dir = scope_backup_dir(data_dir, scope_id);
    fs::create_dir_all(&dir)?;

    let now = Local::now();
    let ts = now.format("%Y%m%d_%H%M%S_%3f").to_string();
    let short_uid = &Uuid::new_v4().simple().to_string()[..6];
    let safe_action = sanitize_action(action);
    let stem = format!("{}__{}__{}", ts, short_uid, safe_action);
    let file_path = dir.join(format!("{}.md", stem));

    atomic_write_bytes(&file_path, raw_bytes, true)?;
    prune_old_backups(&dir, BACKUP_KEEP_LIMIT)?;

    Ok(BackupEntry {
        id: stem,
        scope_id: scope_id.to_string(),
        created_at: now.to_rfc3339(),
        action: safe_action,
        size: raw_bytes.len() as u64,
        path: file_path.to_string_lossy().to_string(),
    })
}

fn prune_old_backups(dir: &Path, keep: usize) -> Result<(), AppError> {
    let mut files: Vec<PathBuf> = fs::read_dir(dir)?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();
    if files.len() > keep {
        let remove_count = files.len() - keep;
        for old in files.into_iter().take(remove_count) {
            let _ = fs::remove_file(old);
        }
    }
    Ok(())
}

/// List backups for `scope_id` sorted newest first.
pub fn list_backups(data_dir: &Path, scope_id: &str) -> Result<Vec<BackupEntry>, AppError> {
    let dir = scope_backup_dir(data_dir, scope_id);
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut files: Vec<PathBuf> = fs::read_dir(&dir)?
        .filter_map(|e| e.ok())
        .map(|e| e.path())
        .filter(|p| p.is_file() && p.extension().and_then(|s| s.to_str()) == Some("md"))
        .collect();
    files.sort();
    files.reverse();
    Ok(files
        .into_iter()
        .filter_map(|p| parse_entry(scope_id, &p))
        .collect())
}

pub fn read_backup_bytes(
    data_dir: &Path,
    scope_id: &str,
    backup_id: &str,
) -> Result<(BackupEntry, Vec<u8>), AppError> {
    validate_backup_id(backup_id)?;
    let path = scope_backup_dir(data_dir, scope_id).join(format!("{}.md", backup_id));
    if !path.is_file() {
        return Err(AppError::NotFound(format!("未找到快照 {}", backup_id)));
    }
    let bytes = fs::read(&path)?;
    let entry = parse_entry(scope_id, &path)
        .ok_or_else(|| AppError::Io("读取快照元信息失败".to_string()))?;
    Ok((entry, bytes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Duration;
    use tempfile::tempdir;

    #[test]
    fn rolls_and_keeps_latest_20_backups() {
        let tmp = tempdir().unwrap();
        for i in 0..25 {
            let content = format!("version {}", i);
            create_backup(tmp.path(), "preset:codex", "push", content.as_bytes()).unwrap();
            thread::sleep(Duration::from_millis(2));
        }
        let listed = list_backups(tmp.path(), "preset:codex").unwrap();
        assert_eq!(listed.len(), BACKUP_KEEP_LIMIT);

        let (_, newest) = read_backup_bytes(tmp.path(), "preset:codex", &listed[0].id).unwrap();
        assert_eq!(String::from_utf8(newest).unwrap(), "version 24");

        let (_, oldest) = read_backup_bytes(
            tmp.path(),
            "preset:codex",
            &listed[BACKUP_KEEP_LIMIT - 1].id,
        )
        .unwrap();
        assert_eq!(String::from_utf8(oldest).unwrap(), "version 5");
    }

    #[test]
    fn rejects_path_traversal_backup_id() {
        let tmp = tempdir().unwrap();
        assert!(read_backup_bytes(tmp.path(), "_canonical", "../config").is_err());
    }
}
