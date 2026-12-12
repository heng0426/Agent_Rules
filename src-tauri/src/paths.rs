use crate::models::AppError;
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};

pub const APP_DATA_ROOT_FOLDER: &str = "HengSwDoc";
pub const APP_PROJECT_FOLDER: &str = "Agent_Rules";
pub const DEFAULT_CANONICAL_FILENAME: &str = "AGENTS.md";
pub const DATA_DIR_ENV_OVERRIDE: &str = "AGENT_RULES_DATA_DIR";

/// Single encapsulated entrypoint for locating `<Documents>\HengSwDoc\Agent_Rules\`.
/// Honors `AGENT_RULES_DATA_DIR` override for tests or custom user redirection.
pub fn resolve_data_dir() -> Result<PathBuf, AppError> {
    if let Ok(custom) = std::env::var(DATA_DIR_ENV_OVERRIDE) {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return expand_user_path(trimmed);
        }
    }
    let docs = dirs::document_dir()
        .ok_or_else(|| AppError::Path("无法获取操作系统「文档」目录".to_string()))?;
    Ok(docs.join(APP_DATA_ROOT_FOLDER).join(APP_PROJECT_FOLDER))
}

pub fn default_canonical_path(data_dir: &Path) -> PathBuf {
    data_dir.join(DEFAULT_CANONICAL_FILENAME)
}

pub fn expand_user_path(raw: &str) -> Result<PathBuf, AppError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(AppError::Path("路径不能为空".to_string()));
    }

    let replaced_env = if let Ok(profile) = std::env::var("USERPROFILE") {
        trimmed
            .replace("%USERPROFILE%", &profile)
            .replace("%userprofile%", &profile)
    } else {
        trimmed.to_string()
    };

    if replaced_env == "~" {
        return dirs::home_dir().ok_or_else(|| AppError::Path("无法解析用户主目录 ~".to_string()));
    }
    if let Some(rest) = replaced_env
        .strip_prefix("~/")
        .or_else(|| replaced_env.strip_prefix("~\\"))
    {
        let home =
            dirs::home_dir().ok_or_else(|| AppError::Path("无法解析用户主目录 ~".to_string()))?;
        return Ok(home.join(rest));
    }

    Ok(PathBuf::from(replaced_env))
}

pub fn shorten_display_path(path: &Path) -> String {
    let raw = path.to_string_lossy().to_string();
    if let Some(home) = dirs::home_dir() {
        let home_str = home.to_string_lossy().to_string();
        #[cfg(target_os = "windows")]
        {
            let raw_l = raw.to_lowercase();
            let home_l = home_str.to_lowercase();
            if raw_l == home_l {
                return "~".to_string();
            }
            if raw_l.starts_with(&(home_l.clone() + "\\"))
                || raw_l.starts_with(&(home_l + "/"))
            {
                let suffix = &raw[home_str.len()..];
                return format!("~{}", suffix);
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            if let Ok(rel) = path.strip_prefix(&home) {
                return format!("~/{}", rel.to_string_lossy());
            }
        }
    }
    raw
}

/// Normalize a path lexically (and canonically if present) for reliable equality / self-loop checks.
pub fn normalize_compare_key(path: &Path) -> String {
    let resolved = if path.exists() {
        std::fs::canonicalize(path).unwrap_or_else(|_| lexical_normalize(path))
    } else if let (Some(parent), Some(name)) = (path.parent(), path.file_name()) {
        if parent.exists() {
            std::fs::canonicalize(parent)
                .map(|p| p.join(name))
                .unwrap_or_else(|_| lexical_normalize(path))
        } else {
            lexical_normalize(path)
        }
    } else {
        lexical_normalize(path)
    };

    let mut s = resolved.to_string_lossy().to_string();
    #[cfg(target_os = "windows")]
    {
        if let Some(stripped) = s.strip_prefix(r"\\?\") {
            s = stripped.to_string();
        }
        s = s.replace('/', "\\").to_lowercase();
    }
    s
}

pub fn paths_refer_same_file(a: &Path, b: &Path) -> bool {
    normalize_compare_key(a) == normalize_compare_key(b)
}

fn lexical_normalize(path: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                out.pop();
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Produce a deterministic, collision-free safe directory name for backup scopes.
pub fn sanitize_scope_dir(scope_id: &str) -> String {
    if scope_id == "_canonical" {
        return "_canonical".to_string();
    }
    let clean: String = scope_id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c
            } else {
                '_'
            }
        })
        .take(40)
        .collect();
    let mut hasher = Sha256::new();
    hasher.update(scope_id.as_bytes());
    let hash = format!("{:x}", hasher.finalize());
    format!("{}_{}", clean, &hash[..8])
}

/// Wildcard matcher supporting `*` and `?` (case-insensitive on Windows).
pub fn wildcard_match(pattern: &str, text: &str) -> bool {
    #[cfg(target_os = "windows")]
    let (p_chars, t_chars): (Vec<char>, Vec<char>) = (
        pattern.to_lowercase().chars().collect(),
        text.to_lowercase().chars().collect(),
    );
    #[cfg(not(target_os = "windows"))]
    let (p_chars, t_chars): (Vec<char>, Vec<char>) =
        (pattern.chars().collect(), text.chars().collect());

    let (mut pi, mut ti) = (0usize, 0usize);
    let mut star_idx: Option<usize> = None;
    let mut match_idx: usize = 0;

    while ti < t_chars.len() {
        if pi < p_chars.len() && (p_chars[pi] == '?' || p_chars[pi] == t_chars[ti]) {
            pi += 1;
            ti += 1;
        } else if pi < p_chars.len() && p_chars[pi] == '*' {
            star_idx = Some(pi);
            match_idx = ti;
            pi += 1;
        } else if let Some(si) = star_idx {
            pi = si + 1;
            match_idx += 1;
            ti = match_idx;
        } else {
            return false;
        }
    }

    while pi < p_chars.len() && p_chars[pi] == '*' {
        pi += 1;
    }
    pi == p_chars.len()
}

/// Format a WorkBuddy user directory like `user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal`
/// into a readable compact label `personal · 2affba5a`.
pub fn friendly_subdir_label(subdir: &str) -> String {
    let parts: Vec<&str> = subdir.split('-').collect();
    if parts.len() >= 7 && parts[0].eq_ignore_ascii_case("user") {
        let short_id = parts[1];
        let tag = parts[6..].join("-");
        if !tag.is_empty() && !short_id.is_empty() {
            return format!("{} · {}", tag, short_id);
        }
    }
    if parts.len() >= 2 && parts[0].eq_ignore_ascii_case("user") && !parts[1].is_empty() {
        return format!("user · {}", &parts[1][..parts[1].len().min(8)]);
    }
    subdir.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn wildcard_matches_workbuddy_users_and_skips_other_dirs() {
        assert!(wildcard_match(
            "user-*",
            "user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal"
        ));
        assert!(wildcard_match("user-*", "USER-abc-work"));
        assert!(!wildcard_match("user-*", "cache"));
        assert!(!wildcard_match("user-*", "logs"));
        assert!(wildcard_match("profile-??", "profile-01"));
        assert!(!wildcard_match("profile-??", "profile-001"));
    }

    #[test]
    fn friendly_label_extracts_workbuddy_tag_and_short_uuid() {
        assert_eq!(
            friendly_subdir_label("user-2affba5a-1100-463f-ad68-e1a41fe7ab48-personal"),
            "personal · 2affba5a"
        );
        assert_eq!(
            friendly_subdir_label("user-9911aa22-0000-0000-0000-000000000000-team-dev"),
            "team-dev · 9911aa22"
        );
        assert_eq!(friendly_subdir_label("custom-profile"), "custom-profile");
    }

    #[test]
    fn scope_dir_is_safe_and_unique() {
        assert_eq!(sanitize_scope_dir("_canonical"), "_canonical");
        let a = sanitize_scope_dir("rule:workbuddy:user-a");
        let b = sanitize_scope_dir("rule:workbuddy:user-b");
        assert_ne!(a, b);
        assert!(!a.contains(':'));
    }
}
