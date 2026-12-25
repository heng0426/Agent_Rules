pub mod app_update;
pub mod backup;
pub mod commands;
pub mod diff_engine;
pub mod managed_block;
pub mod models;
pub mod normalize;
pub mod paths;
pub mod presets;
pub mod proxy;
pub mod state_machine;
pub mod storage;
pub mod sync_ops;
pub mod watcher;

use crate::commands::{AppState, EVENT_RULES_CHANGED};
use crate::models::ThemeMode;
use crate::paths::resolve_data_dir;
use crate::storage::{load_config, load_state};
use crate::watcher::FileWatcherManager;
use std::sync::{Arc, Mutex};
use tauri::{Emitter, Manager};

#[cfg(target_os = "windows")]
fn refresh_windows_non_client_frame(window: &tauri::WebviewWindow) {
    use std::ffi::c_void;

    const SWP_NOSIZE: u32 = 0x0001;
    const SWP_NOMOVE: u32 = 0x0002;
    const SWP_NOZORDER: u32 = 0x0004;
    const SWP_NOACTIVATE: u32 = 0x0010;
    const SWP_FRAMECHANGED: u32 = 0x0020;

    const RDW_INVALIDATE: u32 = 0x0001;
    const RDW_UPDATENOW: u32 = 0x0100;
    const RDW_FRAME: u32 = 0x0400;

    #[link(name = "user32")]
    extern "system" {
        fn SetWindowPos(
            hwnd: *mut c_void,
            hwnd_insert_after: *mut c_void,
            x: i32,
            y: i32,
            cx: i32,
            cy: i32,
            uflags: u32,
        ) -> i32;
        fn RedrawWindow(
            hwnd: *mut c_void,
            lprc_update: *const c_void,
            hrgn_update: *mut c_void,
            flags: u32,
        ) -> i32;
    }

    if let Ok(hwnd) = window.hwnd() {
        unsafe {
            let raw = hwnd.0 as *mut c_void;
            SetWindowPos(
                raw,
                std::ptr::null_mut(),
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
            RedrawWindow(
                raw,
                std::ptr::null(),
                std::ptr::null_mut(),
                RDW_FRAME | RDW_INVALIDATE | RDW_UPDATENOW,
            );
        }
    }
}

#[cfg(not(target_os = "windows"))]
fn refresh_windows_non_client_frame(_window: &tauri::WebviewWindow) {}

pub fn apply_window_theme(app: &tauri::AppHandle, theme: ThemeMode) {
    if let Some(window) = app.get_webview_window("main") {
        let native_theme = match theme {
            ThemeMode::Light => Some(tauri::Theme::Light),
            ThemeMode::Dark => Some(tauri::Theme::Dark),
            ThemeMode::System => None,
        };
        let _ = window.set_theme(native_theme);
        refresh_windows_non_client_frame(&window);
    }
}

fn focus_main_window(app: &tauri::AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}

#[tauri::command]
fn detect_system_proxy() -> Option<String> {
    proxy::detect_system_proxy()
}

#[tauri::command]
fn get_app_update_state(state: tauri::State<'_, AppState>) -> app_update::AppUpdateStatus {
    state.app_update.snapshot()
}

#[tauri::command]
fn consume_post_update_notice(app: tauri::AppHandle) -> Option<String> {
    let state = app.state::<AppState>();
    let notice = state.app_update.consume_post_update_notice();
    if notice.is_some() {
        let _ = app.emit("app-update-state", state.app_update.snapshot());
    }
    notice
}

#[tauri::command]
async fn check_app_update(app: tauri::AppHandle) -> Result<app_update::AppUpdateStatus, String> {
    Ok(app_update::check_for_updates(app, true).await)
}

#[tauri::command]
fn start_app_update_download(app: tauri::AppHandle) -> Result<(), String> {
    app_update::spawn_windows_update_download(app)
}

#[tauri::command]
fn cancel_app_update(state: tauri::State<'_, AppState>) -> app_update::AppUpdateStatus {
    app_update::cancel_active_update(&state.app_update)
}

#[tauri::command]
fn apply_app_update(app: tauri::AppHandle) -> Result<(), String> {
    app_update::apply_staged_windows_update(&app)?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn skip_app_update_version(
    app: tauri::AppHandle,
    version: String,
) -> Result<app_update::AppUpdateStatus, String> {
    app_update::skip_update_version(&app, version)
}

#[tauri::command]
fn export_staged_windows_update(state: tauri::State<'_, AppState>) -> Result<String, String> {
    app_update::export_staged_windows_update_to_downloads(&state.app_update)
}

#[tauri::command]
fn save_update_settings(app: tauri::AppHandle, auto_check: bool) -> Result<(), String> {
    let state = app.state::<AppState>();
    let mut cfg = state
        .config
        .lock()
        .map_err(|_| "读取配置锁失败".to_string())?;
    cfg.update.auto_check = auto_check;
    storage::save_config(&state.data_dir, &cfg).map_err(String::from)
}

#[tauri::command]
fn relaunch_as_admin(app: tauri::AppHandle) -> Result<(), String> {
    app_update::relaunch_as_admin()?;
    app.exit(0);
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let post_update_notice = app_update::handle_startup_update_args();
    let data_dir = resolve_data_dir().expect("无法获取系统文档目录");
    let mut initial_config = load_config(&data_dir).unwrap_or_else(|_| {
        let canonical = paths::default_canonical_path(&data_dir);
        models::AppConfig::with_default_canonical(canonical.to_string_lossy().to_string())
    });
    if !initial_config.update.skipped_version.trim().is_empty()
        && !app_update::is_newer_version(
            &initial_config.update.skipped_version,
            app_update::APP_VERSION,
        )
    {
        initial_config.update.skipped_version.clear();
        let _ = storage::save_config(&data_dir, &initial_config);
    }
    let last_checked = initial_config.update.last_checked_at;
    let initial_state = load_state(&data_dir).unwrap_or_default();
    let initial_theme = initial_config.theme;

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            focus_main_window(app);
        }))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .setup(move |app| {
            let handle = app.handle().clone();
            let emit_handle = handle.clone();
            let watcher = Arc::new(FileWatcherManager::new(move |payload| {
                let _ = emit_handle.emit(EVENT_RULES_CHANGED, payload);
            }));
            watcher.reconfigure(&initial_config);

            app.manage(AppState {
                data_dir: data_dir.clone(),
                config: Mutex::new(initial_config),
                sync_state: Mutex::new(initial_state),
                watcher,
                app_update: Arc::new(app_update::AppUpdateManager::new(
                    last_checked,
                    post_update_notice,
                )),
            });

            apply_window_theme(&handle, initial_theme);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
                refresh_windows_non_client_frame(&window);
            }

            let update_handle = handle.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_secs(8)).await;
                app_update::maybe_auto_check_on_startup(update_handle).await;
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::get_dashboard,
            commands::get_presets,
            commands::get_canonical_content,
            commands::save_canonical_content,
            commands::complete_onboarding,
            commands::add_preset_targets,
            commands::add_custom_target,
            commands::add_directory_rule,
            commands::update_target_options,
            commands::remove_target,
            commands::restore_rule_subdirs,
            commands::reorder_sidebar_items,
            commands::get_target_diff,
            commands::push_target,
            commands::push_all_safe,
            commands::init_managed_block,
            commands::write_back_target,
            commands::resolve_conflict,
            commands::list_backups,
            commands::preview_backup,
            commands::restore_backup,
            commands::update_settings,
            commands::open_in_editor,
            commands::open_in_explorer,
            detect_system_proxy,
            get_app_update_state,
            consume_post_update_notice,
            check_app_update,
            start_app_update_download,
            cancel_app_update,
            apply_app_update,
            skip_app_update_version,
            export_staged_windows_update,
            save_update_settings,
            relaunch_as_admin,
        ])
        .run(tauri::generate_context!())
        .expect("运行 Agent Rules 失败");
}
