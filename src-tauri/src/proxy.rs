use serde::{Deserialize, Serialize};
use std::time::Duration;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum ProxyMode {
    #[default]
    System,
    Custom,
    Direct,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ProxyConfig {
    #[serde(default)]
    pub mode: ProxyMode,
    #[serde(default)]
    pub url: String,
}

impl Default for ProxyConfig {
    fn default() -> Self {
        Self {
            mode: ProxyMode::System,
            url: String::new(),
        }
    }
}

pub fn normalize_proxy_url(raw: &str, default_scheme: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Some((scheme, rest)) = trimmed.split_once("://") {
        let rest = rest.trim();
        if rest.is_empty() {
            return None;
        }
        let lower_scheme = scheme.trim().to_ascii_lowercase();
        let normalized_scheme = match lower_scheme.as_str() {
            "socks" => "socks5h",
            other => other,
        };
        return Some(format!("{normalized_scheme}://{rest}"));
    }
    Some(format!("{default_scheme}://{trimmed}"))
}

pub fn parse_windows_proxy_server(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    if !trimmed.contains('=') {
        return normalize_proxy_url(trimmed, "http");
    }

    let mut entries: Vec<(String, String)> = Vec::new();
    for part in trimmed.split(';') {
        if let Some((k, v)) = part.split_once('=') {
            let key = k.trim().to_ascii_lowercase();
            let val = v.trim().to_string();
            if !key.is_empty() && !val.is_empty() {
                entries.push((key, val));
            }
        }
    }

    for key in ["https", "http"] {
        if let Some((_, val)) = entries.iter().find(|(k, _)| k == key) {
            if let Some(url) = normalize_proxy_url(val, "http") {
                return Some(url);
            }
        }
    }
    for key in ["socks", "socks5", "socks5h", "socks4"] {
        if let Some((_, val)) = entries.iter().find(|(k, _)| k == key) {
            if let Some(url) = normalize_proxy_url(val, "socks5h") {
                return Some(url);
            }
        }
    }
    entries
        .into_iter()
        .find_map(|(_, val)| normalize_proxy_url(&val, "http"))
}

#[cfg(windows)]
fn detect_windows_registry_proxy() -> Option<String> {
    const HKEY_CURRENT_USER: isize = 0x8000_0001u32 as usize as isize;
    const KEY_READ: u32 = 0x0002_0019;
    const REG_SZ: u32 = 1;
    const REG_EXPAND_SZ: u32 = 2;
    const REG_DWORD: u32 = 4;

    #[link(name = "advapi32")]
    extern "system" {
        fn RegOpenKeyExW(
            hkey: isize,
            sub_key: *const u16,
            options: u32,
            sam: u32,
            result: *mut isize,
        ) -> i32;
        fn RegQueryValueExW(
            hkey: isize,
            value_name: *const u16,
            reserved: *mut u32,
            value_type: *mut u32,
            data: *mut u8,
            data_len: *mut u32,
        ) -> i32;
        fn RegCloseKey(hkey: isize) -> i32;
    }

    fn to_wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(std::iter::once(0)).collect()
    }

    fn read_dword(hkey: isize, name: &str) -> Option<u32> {
        let wide = to_wide(name);
        let mut vtype: u32 = 0;
        let mut data: u32 = 0;
        let mut len = std::mem::size_of::<u32>() as u32;
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                wide.as_ptr(),
                std::ptr::null_mut(),
                &mut vtype,
                (&mut data as *mut u32).cast::<u8>(),
                &mut len,
            )
        };
        if status == 0 && vtype == REG_DWORD {
            Some(data)
        } else {
            None
        }
    }

    fn read_sz(hkey: isize, name: &str) -> Option<String> {
        let wide = to_wide(name);
        let mut vtype: u32 = 0;
        let mut len: u32 = 0;
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                wide.as_ptr(),
                std::ptr::null_mut(),
                &mut vtype,
                std::ptr::null_mut(),
                &mut len,
            )
        };
        if status != 0 || len == 0 || (vtype != REG_SZ && vtype != REG_EXPAND_SZ) {
            return None;
        }
        let mut buf = vec![0u16; (len as usize).div_ceil(2)];
        let status = unsafe {
            RegQueryValueExW(
                hkey,
                wide.as_ptr(),
                std::ptr::null_mut(),
                &mut vtype,
                buf.as_mut_ptr().cast::<u8>(),
                &mut len,
            )
        };
        if status != 0 {
            return None;
        }
        let valid = (len as usize) / 2;
        let slice = &buf[..valid.min(buf.len())];
        let end = slice.iter().position(|&c| c == 0).unwrap_or(slice.len());
        let text = String::from_utf16_lossy(&slice[..end]).trim().to_string();
        if text.is_empty() {
            None
        } else {
            Some(text)
        }
    }

    let subkey = to_wide(r"Software\Microsoft\Windows\CurrentVersion\Internet Settings");
    let mut hkey: isize = 0;
    let status = unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, subkey.as_ptr(), 0, KEY_READ, &mut hkey) };
    if status != 0 || hkey == 0 {
        return None;
    }

    let result = if read_dword(hkey, "ProxyEnable").unwrap_or(0) != 0 {
        read_sz(hkey, "ProxyServer").and_then(|raw| parse_windows_proxy_server(&raw))
    } else {
        None
    };

    unsafe {
        let _ = RegCloseKey(hkey);
    }
    result
}

#[cfg(not(windows))]
fn detect_windows_registry_proxy() -> Option<String> {
    None
}

fn detect_env_proxy() -> Option<String> {
    for key in [
        "HTTPS_PROXY",
        "https_proxy",
        "ALL_PROXY",
        "all_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        if let Ok(val) = std::env::var(key) {
            if let Some(url) = normalize_proxy_url(&val, "http") {
                return Some(url);
            }
        }
    }
    None
}

pub fn detect_system_proxy() -> Option<String> {
    detect_windows_registry_proxy().or_else(detect_env_proxy)
}

pub fn validate_proxy_url(raw: &str) -> Result<String, String> {
    let normalized = normalize_proxy_url(raw, "http")
        .ok_or_else(|| "请输入有效的代理地址（如 http://127.0.0.1:7897）".to_string())?;
    let Some((scheme, rest)) = normalized.split_once("://") else {
        return Err("代理地址格式不正确".to_string());
    };
    if !matches!(scheme, "http" | "https" | "socks5" | "socks5h") {
        return Err(format!(
            "不支持的代理协议 `{scheme}`，仅支持 http / https / socks5 / socks5h"
        ));
    }
    if rest.trim().is_empty() || rest.contains(char::is_whitespace) {
        return Err("代理地址格式不正确，不能包含空格".to_string());
    }
    reqwest::Proxy::all(&normalized)
        .map_err(|e| format!("代理地址无效 ({normalized}): {e}"))?;
    Ok(normalized)
}

pub fn resolve_effective_proxy(cfg: &ProxyConfig) -> Result<Option<String>, String> {
    match cfg.mode {
        ProxyMode::Direct => Ok(None),
        ProxyMode::System => Ok(detect_system_proxy()),
        ProxyMode::Custom => {
            if cfg.url.trim().is_empty() {
                Ok(None)
            } else {
                validate_proxy_url(&cfg.url).map(Some)
            }
        }
    }
}

pub fn build_http_client(
    cfg: &ProxyConfig,
    connect_timeout_secs: u64,
    total_timeout_secs: Option<u64>,
    user_agent: Option<&str>,
) -> Result<(reqwest::Client, Option<String>), String> {
    let effective = resolve_effective_proxy(cfg)?;
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .connect_timeout(Duration::from_secs(connect_timeout_secs));
    if let Some(secs) = total_timeout_secs {
        builder = builder.timeout(Duration::from_secs(secs));
    }
    if let Some(ua) = user_agent {
        builder = builder.user_agent(ua);
    }
    if let Some(ref proxy_url) = effective {
        let proxy = reqwest::Proxy::all(proxy_url)
            .map_err(|e| format!("代理地址无效 ({proxy_url}): {e}"))?;
        builder = builder.proxy(proxy);
    }
    let client = builder
        .build()
        .map_err(|e| format!("初始化 HTTP 客户端失败: {e}"))?;
    Ok((client, effective))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_windows_proxy_formats_and_validates() {
        assert_eq!(
            parse_windows_proxy_server("127.0.0.1:7897").as_deref(),
            Some("http://127.0.0.1:7897")
        );
        assert_eq!(
            parse_windows_proxy_server("socks=127.0.0.1:10808").as_deref(),
            Some("socks5h://127.0.0.1:10808")
        );
        assert_eq!(
            validate_proxy_url("127.0.0.1:7897").unwrap(),
            "http://127.0.0.1:7897"
        );
        assert!(validate_proxy_url("ftp://127.0.0.1:21").is_err());
    }
}
