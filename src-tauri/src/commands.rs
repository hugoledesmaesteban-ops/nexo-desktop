use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewWindow};

use crate::state::AppState;

pub const TOGGLE_SHORTCUT: &str = "Ctrl+Shift+H";

#[derive(Serialize)]
pub struct AppStateDto {
    pub version: &'static str,
    pub shortcut: &'static str,
    pub room_id: Option<String>,
}

fn main_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("main")
}

fn floating_window(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window("floating")
}

#[cfg(windows)]
fn set_capture_exclusion(window: &WebviewWindow, excluded: bool) -> Result<(), String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowDisplayAffinity, WINDOW_DISPLAY_AFFINITY, WDA_NONE,
    };

    const WDA_EXCLUDEFROMCAPTURE: WINDOW_DISPLAY_AFFINITY =
        WINDOW_DISPLAY_AFFINITY(0x00000011);
    let hwnd: HWND = window.hwnd().map_err(|error| error.to_string())?;
    let result = if excluded {
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_EXCLUDEFROMCAPTURE) }
    } else {
        unsafe { SetWindowDisplayAffinity(hwnd, WDA_NONE) }
    };
    result.map_err(|error| {
        let affinity = if excluded {
            "WDA_EXCLUDEFROMCAPTURE"
        } else {
            "WDA_NONE"
        };
        format!("SetWindowDisplayAffinity({}) falló: {}", affinity, error)
    })
}

#[cfg(not(windows))]
fn set_capture_exclusion(_window: &WebviewWindow, _excluded: bool) -> Result<(), String> {
    Ok(())
}

pub fn setup_floating_widget(app: &AppHandle) {
    if let Some(window) = floating_window(app) {
        let _ = set_capture_exclusion(&window, true);
    }
}

fn show_floating_widget(app: &AppHandle) {
    if let Some(window) = floating_window(app) {
        let _ = set_capture_exclusion(&window, true);
        let _ = window.show();
    }
}

fn hide_floating_widget(app: &AppHandle) {
    if let Some(window) = floating_window(app) {
        let _ = window.hide();
    }
}

pub fn show_window(app: &AppHandle) {
    restore_main_window(app.clone());
}

pub fn toggle_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        if window.is_visible().unwrap_or(false) {
            hide_main_window(app);
        } else {
            show_window(app);
        }
    }
}

#[tauri::command]
pub fn get_state(state: tauri::State<'_, AppState>) -> AppStateDto {
    let room_id = state.room_id.lock().unwrap().clone();
    AppStateDto {
        version: env!("CARGO_PKG_VERSION"),
        shortcut: TOGGLE_SHORTCUT,
        room_id,
    }
}

fn hide_main_window(app: &AppHandle) {
    if let Some(window) = main_window(app) {
        let _ = window.hide();
    }
    show_floating_widget(app);
}

#[tauri::command]
pub fn hide_window(app: AppHandle) {
    hide_main_window(&app);
}

#[tauri::command]
pub fn minimize_window(app: AppHandle) {
    if let Some(window) = main_window(&app) {
        let _ = window.minimize();
    }
    show_floating_widget(&app);
}

#[tauri::command]
pub fn toggle_window_command(app: AppHandle) {
    toggle_window(&app);
}

#[tauri::command]
pub fn restore_main_window(app: AppHandle) {
    let hide_from_capture = app
        .try_state::<AppState>()
        .map(|state| *state.hide_from_capture.lock().unwrap())
        .unwrap_or(false);
    if let Some(window) = main_window(&app) {
        if hide_from_capture {
            let _ = set_capture_exclusion(&window, true);
        }
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_skip_taskbar(true);
        if hide_from_capture {
            let _ = set_capture_exclusion(&window, true);
        }
        let _ = window.set_focus();
    }
    hide_floating_widget(&app);
}

#[tauri::command]
pub fn toggle_capture_visibility(app: AppHandle, hide: bool) -> Result<(), String> {
    let window = main_window(&app)
        .ok_or_else(|| "No se encontró la ventana principal.".to_string())?;
    set_capture_exclusion(&window, hide).map_err(|error| {
        let message = format!(
            "No se pudo cambiar la visibilidad de captura (hide={}): {}",
            hide, error
        );
        eprintln!("{}", message);
        message
    })?;
    if let Some(state) = app.try_state::<AppState>() {
        *state.hide_from_capture.lock().unwrap() = hide;
    }
    Ok(())
}
