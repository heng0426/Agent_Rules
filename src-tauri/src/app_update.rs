use crate::commands::AppState;
use crate::proxy::{self, ProxyConfig};
use crate::storage::save_config;
use chrono::Utc;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager};
use tokio::sync::watch;

pub const GITHUB_REPO: &str = "heng0426/Agent_Rules";
pub const RELEASE_MANIFEST_ASSET: &str = "release-manifest.json";
pub const AUTO_CHECK_INTERVAL_MS: i64 = 6 * 3600 * 1000;
pub const APP_VERSION: &str = env!("CARGO_PKG_VERSION");
const WINDOWS_EXE_NAME: &str = "AgentRules.exe";
const EXPORT_SUBDIR: &str = "Agent_Rules";
const TEMP_STAGING_DIR: &str = "agent_rules_update";
const USER_AGENT_PREFIX: &str = "AgentRules-Windows";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateConfig {
    #[serde(default = "default_true")]
    pub auto_check: bool,
    #[serde(default)]
    pub skipped_version: String,
    #[serde(default)]
    pub last_checked_at: i64,
}

fn default_true() -> bool {
    true
}

impl Default for UpdateConfig {
    fn default() -> Self {
        Self {
            auto_check: true,
            skipped_version: String::new(),
            last_checked_at: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WindowsReleaseAsset {
    pub version: String,
    pub file_name: String,
    #[serde(default)]
    pub asset_name: String,
    pub sha256: String,
    pub size_bytes: u64,
    #[serde(default)]
    pub url: String,
    #[serde(default)]
    pub mirrors: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseManifest {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub release_version: String,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub changelog: Vec<String>,
    #[serde(default)]
    pub windows: Option<WindowsReleaseAsset>,
}

fn default_schema_version() -> u32 {
    1
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowsUpdateInfo {
    pub version: String,
    pub file_name: String,
    pub sha256: String,
    pub size_bytes: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppUpdateStatus {
    pub phase: String,
    pub current_version: String,
    pub latest_windows: Option<WindowsUpdateInfo>,
    pub changelog: Vec<String>,
    pub published_at: Option<String>,
    pub downloaded_bytes: u64,
    pub total_bytes: u64,
    pub speed_bps: u64,
    pub percent: u8,
    pub staged_ready: bool,
    pub can_self_replace: bool,
    pub self_replace_block_reason: Option<String>,
    pub last_checked_at: i64,
    pub error: Option<String>,
    pub skipped: bool,
    pub post_update_notice: Option<String>,
}

impl AppUpdateStatus {
    pub fn initial(last_checked_at: i64, post_update_notice: Option<String>) -> Self {
        let (can_replace, reason) = evaluate_self_replace_capability();
        Self {
            phase: "idle".to_string(),
            current_version: APP_VERSION.to_string(),
            latest_windows: None,
            changelog: Vec::new(),
            published_at: None,
            downloaded_bytes: 0,
            total_bytes: 0,
            speed_bps: 0,
            percent: 0,
            staged_ready: false,
            can_self_replace: can_replace,
            self_replace_block_reason: reason,
            last_checked_at,
            error: None,
            skipped: false,
            post_update_notice,
        }
    }
}

#[derive(Debug, Clone)]
pub struct DownloadCandidate {
    pub url: String,
    pub accept_octet_stream: bool,
}

#[derive(Debug, Clone)]
pub struct FetchedRelease {
    pub manifest: ReleaseManifest,
    pub api_assets: HashMap<String, (String, u64)>,
}

#[derive(Debug, Clone)]
pub struct ReleaseSourceEndpoints {
    pub api_latest_url: String,
    pub direct_manifest_url: String,
    pub allow_loopback_http: bool,
}

impl Default for ReleaseSourceEndpoints {
    fn default() -> Self {
        Self {
            api_latest_url: format!("https://api.github.com/repos/{GITHUB_REPO}/releases/latest"),
            direct_manifest_url: format!(
                "https://github.com/{GITHUB_REPO}/releases/latest/download/{RELEASE_MANIFEST_ASSET}"
            ),
            allow_loopback_http: false,
        }
    }
}

pub struct AppUpdateManager {
    pub status: RwLock<AppUpdateStatus>,
    pub cached_release: RwLock<Option<FetchedRelease>>,
    pub cancel_tx: Mutex<Option<watch::Sender<bool>>>,
    pub busy: AtomicBool,
}

impl AppUpdateManager {
    pub fn new(last_checked_at: i64, post_update_notice: Option<String>) -> Self {
        Self {
            status: RwLock::new(AppUpdateStatus::initial(last_checked_at, post_update_notice)),
            cached_release: RwLock::new(None),
            cancel_tx: Mutex::new(None),
            busy: AtomicBool::new(false),
        }
    }

    pub fn snapshot(&self) -> AppUpdateStatus {
        self.status.read().unwrap().clone()
    }

    pub fn consume_post_update_notice(&self) -> Option<String> {
        self.status.write().unwrap().post_update_notice.take()
    }
}

fn emit_status(app: &AppHandle, mgr: &AppUpdateManager) {
    let _ = app.emit("app-update-state", mgr.snapshot());
}

pub fn parse_semver(raw: &str) -> Option<(u64, u64, u64)> {
    let trimmed = raw.trim();
    let stripped = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    let base = stripped.split(['-', '+']).next()?.trim();
    let mut parts = base.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next()?.parse::<u64>().ok()?;
    let patch = parts.next()?.parse::<u64>().ok()?;
    if parts.next().is_some() {
        return None;
    }
    Some((major, minor, patch))
}

pub fn is_newer_version(candidate: &str, current: &str) -> bool {
    match (parse_semver(candidate), parse_semver(current)) {
        (Some(cand), Some(cur)) => cand > cur,
        _ => false,
    }
}

fn is_valid_sha256(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_bare_filename(name: &str, required_ext: &str) -> bool {
    let trimmed = name.trim();
    if trimmed.is_empty()
        || !trimmed.to_ascii_lowercase().ends_with(required_ext)
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains(':')
        || trimmed.contains("..")
    {
        return false;
    }
    let mut comps = Path::new(trimmed).components();
    matches!(comps.next(), Some(Component::Normal(_))) && comps.next().is_none()
}

pub fn is_allowed_download_url(url: &str, allow_loopback_http: bool) -> bool {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(char::is_whitespace) {
        return false;
    }
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("https://") {
        return true;
    }
    if allow_loopback_http
        && (lower.starts_with("http://127.0.0.1:")
            || lower.starts_with("http://127.0.0.1/")
            || lower.starts_with("http://localhost:")
            || lower.starts_with("http://localhost/"))
    {
        return true;
    }
    false
}

pub fn parse_and_validate_manifest(
    raw: &str,
    allow_loopback_http: bool,
) -> Result<ReleaseManifest, String> {
    let mut manifest: ReleaseManifest =
        serde_json::from_str(raw).map_err(|e| format!("解析更新清单失败: {e}"))?;

    manifest.release_version = manifest.release_version.trim().to_string();
    manifest.published_at = manifest
        .published_at
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    manifest.changelog = manifest
        .changelog
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect();

    if let Some(ref mut win) = manifest.windows {
        win.version = win.version.trim().to_string();
        win.file_name = win.file_name.trim().to_string();
        if win.asset_name.trim().is_empty() {
            win.asset_name = win.file_name.clone();
        } else {
            win.asset_name = win.asset_name.trim().to_string();
        }
        win.sha256 = win.sha256.trim().to_ascii_lowercase();
        win.url = win.url.trim().to_string();
        win.mirrors = win
            .mirrors
            .iter()
            .map(|u| u.trim().to_string())
            .filter(|u| is_allowed_download_url(u, allow_loopback_http))
            .collect();

        if parse_semver(&win.version).is_none() {
            return Err("更新清单中的 Windows 版本号无效".to_string());
        }
        if !is_valid_bare_filename(&win.file_name, ".exe") {
            return Err("更新清单中的 Windows 文件名无效".to_string());
        }
        if !is_valid_sha256(&win.sha256) || win.size_bytes == 0 {
            return Err("更新清单中的 Windows 校验信息无效".to_string());
        }
        if !win.url.is_empty() && !is_allowed_download_url(&win.url, allow_loopback_http) {
            return Err("更新清单中的 Windows 下载链接不安全".to_string());
        }
    }

    Ok(manifest)
}

pub fn build_download_candidates(
    asset_name: &str,
    expected_size: u64,
    direct_url: &str,
    mirrors: &[String],
    api_assets: &HashMap<String, (String, u64)>,
    allow_loopback_http: bool,
) -> Vec<DownloadCandidate> {
    let mut out = Vec::new();
    let mut push_unique = |url: &str, accept_octet_stream: bool| {
        let trimmed = url.trim();
        if trimmed.is_empty() || !is_allowed_download_url(trimmed, allow_loopback_http) {
            return;
        }
        if !out.iter().any(|c: &DownloadCandidate| c.url == trimmed) {
            out.push(DownloadCandidate {
                url: trimmed.to_string(),
                accept_octet_stream,
            });
        }
    };

    if let Some((api_url, size)) = api_assets.get(asset_name) {
        if *size == 0 || *size == expected_size {
            push_unique(api_url, true);
        }
    }
    for m in mirrors {
        push_unique(m, false);
    }
    push_unique(direct_url, false);
    out
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseApiResp {
    #[serde(default)]
    assets: Vec<GitHubReleaseAssetApi>,
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseAssetApi {
    name: String,
    url: String,
    #[serde(default)]
    size: u64,
}

#[derive(Debug)]
enum FetchReleaseError {
    NoReleaseYet,
    Message(String),
}

async fn fetch_release_manifest(
    proxy_cfg: &ProxyConfig,
    endpoints: &ReleaseSourceEndpoints,
) -> Result<FetchedRelease, FetchReleaseError> {
    let ua = format!("{USER_AGENT_PREFIX}/{APP_VERSION}");
    let (client, _) = proxy::build_http_client(proxy_cfg, 10, Some(25), Some(&ua))
        .map_err(FetchReleaseError::Message)?;

    let mut api_error: Option<String> = None;
    let mut saw_no_release = false;

    match client
        .get(&endpoints.api_latest_url)
        .header("Accept", "application/vnd.github+json")
        .header("Cache-Control", "no-cache")
        .send()
        .await
    {
        Ok(resp) => {
            if resp.status().as_u16() == 404 {
                saw_no_release = true;
            } else if resp.status().as_u16() == 403 {
                api_error = Some("GitHub API 匿名速率受限".to_string());
            } else if resp.status().is_success() {
                match resp.json::<GitHubReleaseApiResp>().await {
                    Ok(release) => {
                        let mut api_assets = HashMap::new();
                        let mut manifest_api_url: Option<String> = None;
                        for asset in release.assets {
                            if asset.name == RELEASE_MANIFEST_ASSET {
                                manifest_api_url = Some(asset.url.clone());
                            }
                            api_assets.insert(asset.name, (asset.url, asset.size));
                        }
                        if let Some(m_url) = manifest_api_url {
                            match client
                                .get(&m_url)
                                .header("Accept", "application/octet-stream")
                                .header("Cache-Control", "no-cache")
                                .send()
                                .await
                            {
                                Ok(m_resp) if m_resp.status().is_success() => {
                                    match m_resp.text().await {
                                        Ok(body) => {
                                            let manifest = parse_and_validate_manifest(
                                                &body,
                                                endpoints.allow_loopback_http,
                                            )
                                            .map_err(FetchReleaseError::Message)?;
                                            return Ok(FetchedRelease {
                                                manifest,
                                                api_assets,
                                            });
                                        }
                                        Err(e) => {
                                            api_error = Some(format!("读取更新清单失败: {e}"))
                                        }
                                    }
                                }
                                Ok(m_resp) => {
                                    api_error = Some(format!(
                                        "拉取更新清单失败（HTTP {}）",
                                        m_resp.status().as_u16()
                                    ));
                                }
                                Err(e) => {
                                    api_error = Some(format!("拉取更新清单失败: {e}"));
                                }
                            }
                        } else {
                            api_error = Some(format!("最新 Release 缺少 {RELEASE_MANIFEST_ASSET}"));
                        }
                    }
                    Err(e) => api_error = Some(format!("解析 GitHub Release 响应失败: {e}")),
                }
            } else {
                api_error = Some(format!("GitHub API 返回 HTTP {}", resp.status().as_u16()));
            }
        }
        Err(e) => {
            api_error = Some(format!("无法访问 GitHub API: {e}"));
        }
    }

    match client
        .get(&endpoints.direct_manifest_url)
        .header("Cache-Control", "no-cache")
        .send()
        .await
    {
        Ok(resp) if resp.status().is_success() => {
            let body = resp
                .text()
                .await
                .map_err(|e| FetchReleaseError::Message(format!("读取更新清单失败: {e}")))?;
            let manifest = parse_and_validate_manifest(&body, endpoints.allow_loopback_http)
                .map_err(FetchReleaseError::Message)?;
            Ok(FetchedRelease {
                manifest,
                api_assets: HashMap::new(),
            })
        }
        Ok(resp) if resp.status().as_u16() == 404 => Err(FetchReleaseError::NoReleaseYet),
        Ok(resp) => {
            if saw_no_release {
                Err(FetchReleaseError::NoReleaseYet)
            } else {
                Err(FetchReleaseError::Message(format!(
                    "检查更新失败（HTTP {}）{}",
                    resp.status().as_u16(),
                    api_error
                        .map(|e| format!("；API 通道：{e}"))
                        .unwrap_or_default()
                )))
            }
        }
        Err(e) => {
            if saw_no_release {
                Err(FetchReleaseError::NoReleaseYet)
            } else {
                Err(FetchReleaseError::Message(
                    api_error.unwrap_or_else(|| format!("检查更新失败，请检查网络或代理设置: {e}")),
                ))
            }
        }
    }
}

pub fn sha256_file(path: &Path) -> Result<String, String> {
    let mut file = File::open(path).map_err(|e| format!("打开待校验文件失败: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 64 * 1024];
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| format!("读取待校验文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    let digest = hasher.finalize();
    Ok(digest.iter().map(|b| format!("{b:02x}")).collect())
}

pub fn verify_downloaded_binary(
    path: &Path,
    expected_size: u64,
    expected_sha256: &str,
    expected_magic: &[u8],
) -> Result<(), String> {
    let meta = fs::metadata(path).map_err(|_| "安装包文件不存在".to_string())?;
    if !meta.is_file() || meta.len() != expected_size {
        return Err(format!(
            "安装包体积不符（期望 {expected_size} B，实际 {} B）",
            meta.len()
        ));
    }
    if !expected_magic.is_empty() {
        let mut f = File::open(path).map_err(|e| format!("读取安装包头失败: {e}"))?;
        let mut head = vec![0u8; expected_magic.len()];
        f.read_exact(&mut head)
            .map_err(|_| "安装包文件头不完整".to_string())?;
        if head.as_slice() != expected_magic {
            return Err("安装包文件格式校验失败，已中止更新".to_string());
        }
    }
    let actual_sha = sha256_file(path)?;
    if !actual_sha.eq_ignore_ascii_case(expected_sha256) {
        return Err("安装包 SHA-256 校验失败，已中止更新".to_string());
    }
    Ok(())
}

fn current_exe_dir() -> Option<PathBuf> {
    std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
}

fn is_dir_writable(dir: &Path) -> bool {
    let probe = dir.join(format!(".app_update_probe_{}", std::process::id()));
    match File::create(&probe) {
        Ok(mut f) => {
            let ok = f.write_all(b"ok").is_ok();
            drop(f);
            let _ = fs::remove_file(&probe);
            ok
        }
        Err(_) => false,
    }
}

pub fn evaluate_self_replace_capability() -> (bool, Option<String>) {
    if cfg!(debug_assertions) && !cfg!(test) {
        return (
            false,
            Some("当前为开发调试构建，仅支持校验演练，不原地替换调试程序".to_string()),
        );
    }
    let Some(dir) = current_exe_dir() else {
        return (false, Some("无法定位当前程序所在目录".to_string()));
    };
    if !is_dir_writable(&dir) {
        return (
            false,
            Some("当前程序目录无写入权限，请以管理员权限重启或导出手动替换".to_string()),
        );
    }
    (true, None)
}

fn staging_dir_for_windows_update(can_self_replace: bool) -> PathBuf {
    if can_self_replace {
        if let Some(dir) = current_exe_dir() {
            return dir;
        }
    }
    std::env::temp_dir().join(TEMP_STAGING_DIR)
}

fn staged_windows_new_path(can_self_replace: bool) -> PathBuf {
    staging_dir_for_windows_update(can_self_replace).join(format!("{WINDOWS_EXE_NAME}.new"))
}

fn staged_windows_part_path(can_self_replace: bool) -> PathBuf {
    staging_dir_for_windows_update(can_self_replace).join(format!("{WINDOWS_EXE_NAME}.part"))
}

async fn download_to_part_with_candidates<F>(
    proxy_cfg: &ProxyConfig,
    candidates: &[DownloadCandidate],
    part_path: &Path,
    expected_size: u64,
    mut cancel_rx: watch::Receiver<bool>,
    mut on_progress: F,
) -> Result<(), String>
where
    F: FnMut(u64, u64, u64, u8),
{
    if candidates.is_empty() {
        return Err("更新清单缺少可用的下载地址".to_string());
    }
    if let Some(parent) = part_path.parent() {
        fs::create_dir_all(parent).map_err(|e| format!("创建临时目录失败: {e}"))?;
    }

    let ua = format!("{USER_AGENT_PREFIX}/{APP_VERSION}");
    let (client, _) = proxy::build_http_client(proxy_cfg, 12, None, Some(&ua))?;
    let mut last_err = "下载更新失败".to_string();

    for cand in candidates {
        if *cancel_rx.borrow() {
            let _ = fs::remove_file(part_path);
            return Err("已取消更新下载".to_string());
        }

        let mut req = client.get(&cand.url).header("Cache-Control", "no-store");
        if cand.accept_octet_stream {
            req = req.header("Accept", "application/octet-stream");
        }

        let mut resp = match req.send().await {
            Ok(r) if r.status().is_success() => r,
            Ok(r) => {
                last_err = format!("下载失败（HTTP {}）", r.status().as_u16());
                continue;
            }
            Err(e) => {
                last_err = format!("下载请求失败: {e}");
                continue;
            }
        };

        let total = resp.content_length().filter(|&v| v > 0).unwrap_or(expected_size);
        let mut out = File::create(part_path).map_err(|e| format!("创建临时安装包失败: {e}"))?;
        let mut written = 0u64;
        let mut win_start = Instant::now();
        let mut win_bytes = 0u64;
        let mut speed_bps = 0u64;
        let mut last_emit = Instant::now() - Duration::from_secs(1);

        on_progress(0, total, 0, 0);

        let mut stream_ok = true;
        loop {
            let next_chunk = tokio::select! {
                biased;
                _ = cancel_rx.changed() => {
                    if *cancel_rx.borrow() {
                        drop(out);
                        let _ = fs::remove_file(part_path);
                        return Err("已取消更新下载".to_string());
                    }
                    continue;
                }
                chunk = resp.chunk() => chunk,
            };

            match next_chunk {
                Ok(Some(bytes)) => {
                    if let Err(e) = out.write_all(&bytes) {
                        drop(out);
                        let _ = fs::remove_file(part_path);
                        return Err(format!("写入安装包失败: {e}"));
                    }
                    let len = bytes.len() as u64;
                    written += len;
                    win_bytes += len;

                    let win_elapsed = win_start.elapsed().as_secs_f64();
                    if win_elapsed >= 0.35 {
                        speed_bps = (win_bytes as f64 / win_elapsed) as u64;
                        win_start = Instant::now();
                        win_bytes = 0;
                    }
                    if last_emit.elapsed() >= Duration::from_millis(100) || written >= total {
                        let pct = if total > 0 {
                            ((written.saturating_mul(100)) / total).min(100) as u8
                        } else {
                            0
                        };
                        on_progress(written, total, speed_bps, pct);
                        last_emit = Instant::now();
                    }
                }
                Ok(None) => break,
                Err(e) => {
                    last_err = format!("下载中断: {e}");
                    stream_ok = false;
                    break;
                }
            }
        }

        if stream_ok {
            if let Err(e) = out.flush() {
                drop(out);
                let _ = fs::remove_file(part_path);
                return Err(format!("刷新安装包缓存失败: {e}"));
            }
            drop(out);
            let pct = if total > 0 {
                ((written.saturating_mul(100)) / total).min(100) as u8
            } else {
                100
            };
            on_progress(written, total, speed_bps, pct);
            return Ok(());
        } else {
            drop(out);
            let _ = fs::remove_file(part_path);
        }
    }

    Err(last_err)
}

pub async fn check_for_updates(app: AppHandle, manual: bool) -> AppUpdateStatus {
    let state = app.state::<AppState>();
    let mgr = Arc::clone(&state.app_update);
    if mgr.busy.swap(true, Ordering::SeqCst) {
        return mgr.snapshot();
    }
    let _busy_guard = ResetAtomicBoolGuard(&mgr.busy);

    let (proxy_cfg, skipped_version, data_dir) = {
        let cfg = state.config.lock().unwrap();
        (
            cfg.proxy.clone(),
            cfg.update.skipped_version.clone(),
            state.data_dir.clone(),
        )
    };

    {
        let mut st = mgr.status.write().unwrap();
        if manual || st.phase == "idle" || st.phase == "error" || st.phase == "up_to_date" {
            st.phase = "checking".to_string();
            st.error = None;
        }
    }
    emit_status(&app, &mgr);

    let now_ms = Utc::now().timestamp_millis();
    let result = fetch_release_manifest(&proxy_cfg, &ReleaseSourceEndpoints::default()).await;

    match result {
        Ok(fetched) => {
            {
                let mut cfg = state.config.lock().unwrap();
                cfg.update.last_checked_at = now_ms;
                let _ = save_config(&data_dir, &cfg);
            }

            let win_newer = fetched
                .manifest
                .windows
                .as_ref()
                .filter(|w| is_newer_version(&w.version, APP_VERSION));
            let (can_replace, block_reason) = evaluate_self_replace_capability();

            let staged_ready = if let Some(w) = win_newer {
                let staged = staged_windows_new_path(can_replace);
                verify_downloaded_binary(&staged, w.size_bytes, &w.sha256, b"MZ").is_ok()
            } else {
                false
            };

            let latest_windows = win_newer.map(|w| WindowsUpdateInfo {
                version: w.version.clone(),
                file_name: w.file_name.clone(),
                sha256: w.sha256.clone(),
                size_bytes: w.size_bytes,
            });

            let skipped = latest_windows
                .as_ref()
                .map(|w| !skipped_version.trim().is_empty() && w.version == skipped_version.trim())
                .unwrap_or(false);

            *mgr.cached_release.write().unwrap() = Some(fetched.clone());

            {
                let mut st = mgr.status.write().unwrap();
                st.current_version = APP_VERSION.to_string();
                st.latest_windows = latest_windows.clone();
                st.changelog = fetched.manifest.changelog.clone();
                st.published_at = fetched.manifest.published_at.clone();
                st.last_checked_at = now_ms;
                st.can_self_replace = can_replace;
                st.self_replace_block_reason = block_reason;
                st.staged_ready = staged_ready;
                st.skipped = skipped;
                st.error = None;
                st.downloaded_bytes = if staged_ready {
                    latest_windows.as_ref().map(|w| w.size_bytes).unwrap_or(0)
                } else {
                    0
                };
                st.total_bytes = latest_windows.as_ref().map(|w| w.size_bytes).unwrap_or(0);
                st.speed_bps = 0;
                st.percent = if staged_ready { 100 } else { 0 };
                st.phase = if latest_windows.is_none() {
                    "up_to_date".to_string()
                } else if staged_ready {
                    "ready_to_install".to_string()
                } else {
                    "available".to_string()
                };
            }
            emit_status(&app, &mgr);
            mgr.snapshot()
        }
        Err(FetchReleaseError::NoReleaseYet) => {
            {
                let mut cfg = state.config.lock().unwrap();
                cfg.update.last_checked_at = now_ms;
                let _ = save_config(&data_dir, &cfg);
            }
            {
                let mut st = mgr.status.write().unwrap();
                st.phase = "up_to_date".to_string();
                st.latest_windows = None;
                st.staged_ready = false;
                st.error = None;
                st.last_checked_at = now_ms;
            }
            emit_status(&app, &mgr);
            mgr.snapshot()
        }
        Err(FetchReleaseError::Message(msg)) => {
            {
                let mut st = mgr.status.write().unwrap();
                if manual {
                    st.phase = "error".to_string();
                    st.error = Some(msg);
                } else if st.phase == "checking" {
                    st.phase = "idle".to_string();
                }
            }
            emit_status(&app, &mgr);
            mgr.snapshot()
        }
    }
}

pub async fn maybe_auto_check_on_startup(app: AppHandle) {
    let (enabled, last_checked_at) = {
        let state = app.state::<AppState>();
        let cfg = state.config.lock().unwrap();
        (cfg.update.auto_check, cfg.update.last_checked_at)
    };
    if !enabled {
        return;
    }
    let now_ms = Utc::now().timestamp_millis();
    if last_checked_at > 0 && now_ms.saturating_sub(last_checked_at) < AUTO_CHECK_INTERVAL_MS {
        return;
    }
    let _ = check_for_updates(app, false).await;
}

pub fn spawn_windows_update_download(app: AppHandle) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mgr = Arc::clone(&state.app_update);
    if mgr.busy.swap(true, Ordering::SeqCst) {
        return Err("已有更新任务正在进行中".to_string());
    }

    let fetched = match mgr.cached_release.read().unwrap().clone() {
        Some(f) => f,
        None => {
            mgr.busy.store(false, Ordering::SeqCst);
            return Err("请先检查更新".to_string());
        }
    };
    let Some(win_asset) = fetched
        .manifest
        .windows
        .clone()
        .filter(|w| is_newer_version(&w.version, APP_VERSION))
    else {
        mgr.busy.store(false, Ordering::SeqCst);
        return Err("当前已是最新版本".to_string());
    };

    let proxy_cfg = state.config.lock().unwrap().proxy.clone();
    let (cancel_tx, cancel_rx) = watch::channel(false);
    *mgr.cancel_tx.lock().unwrap() = Some(cancel_tx);

    let app_task = app.clone();
    tauri::async_runtime::spawn(async move {
        let _busy_guard = ResetAtomicBoolGuard(&mgr.busy);
        run_windows_download_inner(
            app_task,
            Arc::clone(&mgr),
            proxy_cfg,
            fetched,
            win_asset,
            cancel_rx,
        )
        .await;
    });
    Ok(())
}

async fn run_windows_download_inner(
    app: AppHandle,
    mgr: Arc<AppUpdateManager>,
    proxy_cfg: ProxyConfig,
    fetched: FetchedRelease,
    win_asset: WindowsReleaseAsset,
    cancel_rx: watch::Receiver<bool>,
) {
    let (can_replace, block_reason) = evaluate_self_replace_capability();
    let staged_new = staged_windows_new_path(can_replace);
    let part_path = staged_windows_part_path(can_replace);

    if verify_downloaded_binary(&staged_new, win_asset.size_bytes, &win_asset.sha256, b"MZ").is_ok()
    {
        {
            let mut st = mgr.status.write().unwrap();
            st.phase = "ready_to_install".to_string();
            st.staged_ready = true;
            st.can_self_replace = can_replace;
            st.self_replace_block_reason = block_reason;
            st.downloaded_bytes = win_asset.size_bytes;
            st.total_bytes = win_asset.size_bytes;
            st.speed_bps = 0;
            st.percent = 100;
            st.error = None;
        }
        emit_status(&app, &mgr);
        *mgr.cancel_tx.lock().unwrap() = None;
        return;
    }

    let candidates = build_download_candidates(
        &win_asset.asset_name,
        win_asset.size_bytes,
        &win_asset.url,
        &win_asset.mirrors,
        &fetched.api_assets,
        false,
    );

    {
        let mut st = mgr.status.write().unwrap();
        st.phase = "downloading".to_string();
        st.downloaded_bytes = 0;
        st.total_bytes = win_asset.size_bytes;
        st.speed_bps = 0;
        st.percent = 0;
        st.staged_ready = false;
        st.can_self_replace = can_replace;
        st.self_replace_block_reason = block_reason.clone();
        st.error = None;
    }
    emit_status(&app, &mgr);

    let app_prog = app.clone();
    let mgr_prog = Arc::clone(&mgr);
    let dl_res = download_to_part_with_candidates(
        &proxy_cfg,
        &candidates,
        &part_path,
        win_asset.size_bytes,
        cancel_rx,
        move |downloaded, total, speed_bps, pct| {
            {
                let mut st = mgr_prog.status.write().unwrap();
                st.downloaded_bytes = downloaded;
                st.total_bytes = total;
                st.speed_bps = speed_bps;
                st.percent = pct;
            }
            emit_status(&app_prog, &mgr_prog);
        },
    )
    .await;

    *mgr.cancel_tx.lock().unwrap() = None;

    if let Err(err) = dl_res {
        let cancelled = err.contains("已取消");
        {
            let mut st = mgr.status.write().unwrap();
            if cancelled {
                st.phase = "available".to_string();
                st.error = None;
            } else {
                st.phase = "error".to_string();
                st.error = Some(err);
            }
            st.speed_bps = 0;
            st.downloaded_bytes = 0;
            st.percent = 0;
        }
        emit_status(&app, &mgr);
        return;
    }

    {
        let mut st = mgr.status.write().unwrap();
        st.phase = "verifying".to_string();
        st.speed_bps = 0;
        st.percent = 100;
    }
    emit_status(&app, &mgr);

    let verify_res =
        verify_downloaded_binary(&part_path, win_asset.size_bytes, &win_asset.sha256, b"MZ");
    if let Err(err) = verify_res {
        let _ = fs::remove_file(&part_path);
        {
            let mut st = mgr.status.write().unwrap();
            st.phase = "error".to_string();
            st.error = Some(err);
            st.staged_ready = false;
            st.percent = 0;
        }
        emit_status(&app, &mgr);
        return;
    }

    if staged_new.exists() {
        let _ = fs::remove_file(&staged_new);
    }
    if let Err(e) = fs::rename(&part_path, &staged_new) {
        let _ = fs::remove_file(&part_path);
        {
            let mut st = mgr.status.write().unwrap();
            st.phase = "error".to_string();
            st.error = Some(format!("写入更新缓存失败: {e}"));
            st.staged_ready = false;
        }
        emit_status(&app, &mgr);
        return;
    }

    {
        let mut st = mgr.status.write().unwrap();
        st.phase = "ready_to_install".to_string();
        st.staged_ready = true;
        st.can_self_replace = can_replace;
        st.self_replace_block_reason = block_reason;
        st.downloaded_bytes = win_asset.size_bytes;
        st.total_bytes = win_asset.size_bytes;
        st.percent = 100;
        st.error = None;
    }
    emit_status(&app, &mgr);
}

pub fn cancel_active_update(mgr: &AppUpdateManager) -> AppUpdateStatus {
    if let Some(tx) = mgr.cancel_tx.lock().unwrap().as_ref() {
        let _ = tx.send(true);
    }
    mgr.snapshot()
}

pub fn skip_update_version(app: &AppHandle, version: String) -> Result<AppUpdateStatus, String> {
    let trimmed = version.trim().to_string();
    if trimmed.is_empty() {
        return Err("版本号不能为空".to_string());
    }
    let state = app.state::<AppState>();
    {
        let mut cfg = state.config.lock().unwrap();
        cfg.update.skipped_version = trimmed.clone();
        save_config(&state.data_dir, &cfg).map_err(String::from)?;
    }
    {
        let mut st = state.app_update.status.write().unwrap();
        if st
            .latest_windows
            .as_ref()
            .map(|w| w.version == trimmed)
            .unwrap_or(false)
        {
            st.skipped = true;
        }
    }
    emit_status(app, &state.app_update);
    Ok(state.app_update.snapshot())
}

pub fn swap_executable_atomic(cur_exe: &Path, staged_new: &Path) -> Result<PathBuf, String> {
    let parent = cur_exe
        .parent()
        .ok_or_else(|| "无法解析当前程序目录".to_string())?;
    let file_name = cur_exe
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "无法解析当前程序文件名".to_string())?;
    let old_exe = parent.join(format!("{file_name}.old"));

    if old_exe.exists() {
        let _ = fs::remove_file(&old_exe);
    }

    fs::rename(cur_exe, &old_exe)
        .map_err(|e| format!("无法移走旧版本程序（可能被杀软或权限阻止）: {e}"))?;

    if let Err(e) = fs::rename(staged_new, cur_exe) {
        let _ = fs::rename(&old_exe, cur_exe);
        return Err(format!("无法写入新版本程序，已回滚原程序: {e}"));
    }

    Ok(old_exe)
}

pub fn apply_staged_windows_update(app: &AppHandle) -> Result<(), String> {
    let (can_replace, reason) = evaluate_self_replace_capability();
    if !can_replace {
        return Err(reason.unwrap_or_else(|| "当前环境不支持原地自替换".to_string()));
    }
    let state = app.state::<AppState>();
    let win_info = state
        .app_update
        .status
        .read()
        .unwrap()
        .latest_windows
        .clone()
        .ok_or_else(|| "没有待安装的新版本".to_string())?;

    let staged_new = staged_windows_new_path(true);
    verify_downloaded_binary(&staged_new, win_info.size_bytes, &win_info.sha256, b"MZ")?;

    let cur_exe = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;

    {
        let mut st = state.app_update.status.write().unwrap();
        st.phase = "installing".to_string();
        st.error = None;
    }
    emit_status(app, &state.app_update);

    let old_exe = swap_executable_atomic(&cur_exe, &staged_new)?;

    let mut cmd = std::process::Command::new(&cur_exe);
    cmd.arg("--wait-pid")
        .arg(std::process::id().to_string())
        .arg("--updated-from")
        .arg(APP_VERSION);

    if let Err(e) = cmd.spawn() {
        let _ = fs::rename(&cur_exe, &staged_new);
        let _ = fs::rename(&old_exe, &cur_exe);
        {
            let mut st = state.app_update.status.write().unwrap();
            st.phase = "error".to_string();
            st.error = Some(format!("启动新版本失败，已恢复旧版: {e}"));
        }
        emit_status(app, &state.app_update);
        return Err(format!("启动新版本失败，已恢复旧版: {e}"));
    }

    Ok(())
}

pub fn export_staged_windows_update_to_downloads(mgr: &AppUpdateManager) -> Result<String, String> {
    let win_info = mgr
        .status
        .read()
        .unwrap()
        .latest_windows
        .clone()
        .ok_or_else(|| "没有已下载的新版本".to_string())?;
    let (can_replace, _) = evaluate_self_replace_capability();
    let staged_new = staged_windows_new_path(can_replace);
    verify_downloaded_binary(&staged_new, win_info.size_bytes, &win_info.sha256, b"MZ")?;

    let downloads = dirs::download_dir()
        .or_else(dirs::home_dir)
        .ok_or_else(|| "无法定位系统下载目录".to_string())?;
    let dest_dir = downloads.join(EXPORT_SUBDIR);
    fs::create_dir_all(&dest_dir).map_err(|e| format!("创建下载目录失败: {e}"))?;
    let stem = WINDOWS_EXE_NAME
        .strip_suffix(".exe")
        .unwrap_or(WINDOWS_EXE_NAME);
    let dest = dest_dir.join(format!("{stem}-v{}.exe", win_info.version));
    fs::copy(&staged_new, &dest).map_err(|e| format!("导出安装包失败: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

#[cfg(windows)]
pub fn relaunch_as_admin() -> Result<(), String> {
    #[link(name = "shell32")]
    extern "system" {
        fn ShellExecuteW(
            hwnd: isize,
            operation: *const u16,
            file: *const u16,
            parameters: *const u16,
            directory: *const u16,
            show_cmd: i32,
        ) -> isize;
    }

    let cur_exe = std::env::current_exe().map_err(|e| format!("获取当前程序路径失败: {e}"))?;
    let op: Vec<u16> = "runas\0".encode_utf16().collect();
    let file: Vec<u16> = cur_exe
        .to_string_lossy()
        .encode_utf16()
        .chain(std::iter::once(0))
        .collect();
    let ret = unsafe {
        ShellExecuteW(
            0,
            op.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            1,
        )
    };
    if ret <= 32 {
        return Err("未能以管理员权限重启（可能已取消 UAC 授权）".to_string());
    }
    Ok(())
}

#[cfg(not(windows))]
pub fn relaunch_as_admin() -> Result<(), String> {
    Err("仅支持 Windows 平台".to_string())
}

#[cfg(windows)]
fn wait_for_pid_exit(pid: u32, timeout_ms: u32) {
    const PROCESS_SYNCHRONIZE: u32 = 0x0010_0000;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(desired_access: u32, inherit_handle: i32, process_id: u32) -> isize;
        fn WaitForSingleObject(handle: isize, milliseconds: u32) -> u32;
        fn CloseHandle(handle: isize) -> i32;
    }

    if pid == 0 || pid == std::process::id() {
        return;
    }
    unsafe {
        let handle = OpenProcess(PROCESS_SYNCHRONIZE, 0, pid);
        if handle != 0 {
            let _ = WaitForSingleObject(handle, timeout_ms);
            let _ = CloseHandle(handle);
        }
    }
}

#[cfg(not(windows))]
fn wait_for_pid_exit(_pid: u32, _timeout_ms: u32) {}

fn cleanup_stale_update_files(retry: bool) {
    let Some(cur_exe) = std::env::current_exe().ok() else {
        return;
    };
    let Some(dir) = cur_exe.parent() else {
        return;
    };
    let exe_name = cur_exe
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or(WINDOWS_EXE_NAME);
    let old_exe = dir.join(format!("{exe_name}.old"));
    let part_exe = dir.join(format!("{exe_name}.part"));

    let _ = fs::remove_file(&part_exe);

    let attempts = if retry { 8 } else { 1 };
    for idx in 0..attempts {
        if !old_exe.exists() {
            break;
        }
        if fs::remove_file(&old_exe).is_ok() {
            break;
        }
        if idx + 1 < attempts {
            std::thread::sleep(Duration::from_millis(150));
        }
    }
}

pub fn handle_startup_update_args() -> Option<String> {
    let args: Vec<String> = std::env::args().collect();
    let mut wait_pid: Option<u32> = None;
    let mut updated_from: Option<String> = None;

    let mut i = 1usize;
    while i < args.len() {
        if args[i] == "--wait-pid" && i + 1 < args.len() {
            wait_pid = args[i + 1].parse::<u32>().ok();
            i += 2;
        } else if args[i] == "--updated-from" && i + 1 < args.len() {
            updated_from = Some(args[i + 1].trim().to_string());
            i += 2;
        } else {
            i += 1;
        }
    }

    if let Some(pid) = wait_pid {
        wait_for_pid_exit(pid, 15_000);
        std::thread::sleep(Duration::from_millis(180));
        cleanup_stale_update_files(true);
    } else {
        cleanup_stale_update_files(false);
    }

    updated_from
        .filter(|old| !old.is_empty() && old != APP_VERSION)
        .map(|old| format!("已从 V{old} 升级到 V{APP_VERSION}"))
}

struct ResetAtomicBoolGuard<'a>(&'a AtomicBool);
impl Drop for ResetAtomicBoolGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use uuid::Uuid;

    const VALID_SHA: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

    #[test]
    fn validates_manifest_and_swaps_atomically() {
        assert!(is_newer_version("1.1.0", "1.0.0"));
        let good = format!(
            r#"{{"schemaVersion":1,"releaseVersion":"1.1.0","changelog":["测试"],"windows":{{"version":"1.1.0","fileName":"AgentRules.exe","sha256":"{VALID_SHA}","sizeBytes":1024,"url":"https://github.com/heng0426/Agent_Rules/releases/download/v1.1.0/AgentRules.exe"}}}}"#
        );
        assert_eq!(
            parse_and_validate_manifest(&good, false)
                .unwrap()
                .windows
                .unwrap()
                .version,
            "1.1.0"
        );
        let dir = std::env::temp_dir().join(format!("ar_upd_{}", Uuid::new_v4().simple()));
        fs::create_dir_all(&dir).unwrap();
        let cur = dir.join("AgentRules.exe");
        let staged = dir.join("AgentRules.exe.new");
        fs::write(&cur, b"MZ-old").unwrap();
        fs::write(&staged, b"MZ-new").unwrap();
        let old = swap_executable_atomic(&cur, &staged).unwrap();
        assert_eq!(fs::read(&cur).unwrap(), b"MZ-new");
        assert_eq!(fs::read(&old).unwrap(), b"MZ-old");
        let _ = fs::remove_dir_all(&dir);
    }
}
