pub mod backup;
pub mod commands;
pub mod diff_engine;
pub mod managed_block;
pub mod models;
pub mod normalize;
pub mod paths;
pub mod presets;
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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let data_dir = resolve_data_dir().expect("无法获取系统文档目录");
    let initial_config = load_config(&data_dir).unwrap_or_else(|_| {
        let canonical = paths::default_canonical_path(&data_dir);
        models::AppConfig::with_default_canonical(canonical.to_string_lossy().to_string())
    });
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
            });

            apply_window_theme(&handle, initial_theme);
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.set_focus();
                refresh_windows_non_client_frame(&window);
            }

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
        ])
        .run(tauri::generate_context!())
        .expect("运行 Agent Rules 失败");
}
