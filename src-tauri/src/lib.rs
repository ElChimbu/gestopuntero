//! GestoPuntero: proceso nativo. Recibe acciones del motor de gestos (WebView) y las ejecuta
//! con SendInput; controla la multimedia y la pantalla completa; gestiona bandeja, atajo global,
//! monitores, indicador en pantalla y estado de pausa (fuente de verdad).

mod control_lock;
mod cursor_overlay;
mod magnifier;
mod foreground;
mod keyboard;
#[cfg(windows)]
mod text_focus;
mod ui_magnet;
mod hotkey;
mod monitors;
#[cfg(windows)]
mod fullscreen;
#[cfg(windows)]
mod audio_sessions;
#[cfg(windows)]
mod media;
#[cfg(windows)]
mod volume;
#[cfg(windows)]
mod mousehook;
#[cfg(windows)]
mod win;

use std::fs::OpenOptions;
use std::io::Write;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use input_exec::{
    Action, Executor, ExecutorConfig, ExecutorHooks, ExecutorNotice, PhysicalActivity, StatsSnapshot, SystemAction,
};
use serde::Serialize;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::{PermissionKind, PermissionResponse};
use tauri::{AppHandle, Emitter, Manager, RunEvent, State, WebviewUrl, WebviewWindowBuilder, WindowEvent, Wry};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};

use hotkey::{HotkeyOption, HotkeyService, HotkeyStatus};
use monitors::MonitorInfo;

const TRAY_ID: &str = "main-tray";
pub(crate) const MAIN_WINDOW: &str = "main";
const HUD_WINDOW: &str = "hud";
const HUD_W: f64 = 460.0;
const HUD_H: f64 = 84.0;
const MINICAM_WINDOW: &str = "minicam";
/// mini-cámara flotante (píxeles lógicos)
const MINICAM_W: f64 = 224.0;
const MINICAM_H: f64 = 184.0;
/// Deben coincidir con `additionalBrowserArgs` de tauri.conf.json: todas las ventanas
/// comparten el mismo entorno de WebView2.
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion,IntensiveWakeUpThrottling,UseEcoQoSForBackgroundProcess --disable-background-timer-throttling --disable-renderer-backgrounding --disable-backgrounding-occluded-windows --autoplay-policy=no-user-gesture-required";
const ICON_ACTIVE: &[u8] = include_bytes!("../icons/tray-active.png");
const ICON_PAUSED: &[u8] = include_bytes!("../icons/tray-paused.png");

enum SysMsg {
    Action(SystemAction),
    Notice(ExecutorNotice),
}

pub struct AppState {
    executor: Executor,
    enabled: AtomicBool,
    quitting: AtomicBool,
    hud_enabled: AtomicBool,
    /// el aplauso también silencia las apps que no se pausan
    mute_others: AtomicBool,
    /// archivo con las apps que silenció el aplauso (se restauran al salir o al reabrir)
    muted_store: Mutex<Option<PathBuf>>,
    hotkey_status: Mutex<HotkeyStatus>,
    hotkey_service: OnceLock<HotkeyService>,
    toggle_item: Mutex<Option<MenuItem<Wry>>>,
    log_path: Mutex<Option<PathBuf>>,
    started: Instant,
    last_stats: Mutex<(Instant, StatsSnapshot)>,
    launched_minimized: bool,
    sys_rx: Mutex<Option<Receiver<SysMsg>>>,
    #[allow(dead_code)]
    physical: Arc<PhysicalActivity>,
    /// llave de gestos: reactivar el control la pide
    lock: control_lock::ControlLock,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ControlState {
    enabled: bool,
    source: &'static str,
}

/// Se pidió activar el control y hace falta la llave de gestos.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct UnlockRequest {
    source: &'static str,
}

/// Mensaje para el indicador en pantalla (y la ventana de configuración).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct HudMessage {
    text: String,
    /// info | ok | warn | active | paused
    tone: String,
    /// mostrarlo en el indicador flotante
    overlay: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSnapshot {
    enabled: bool,
    hotkey: HotkeyStatus,
    hotkey_options: Vec<HotkeyOption>,
    monitors: Vec<MonitorInfo>,
    platform_supported: bool,
    log_path: Option<String>,
    autostart: bool,
    launched_minimized: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Diagnostics {
    stats: StatsSnapshot,
    batches_per_sec: f64,
    uptime_sec: f64,
}

fn now_unix() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

fn snapshot(app: &AppHandle) -> AppSnapshot {
    let state = app.state::<AppState>();
    let hotkey = state.hotkey_status.lock().unwrap().clone();
    let log_path = state.log_path.lock().unwrap().as_ref().map(|p| p.display().to_string());
    AppSnapshot {
        enabled: state.enabled.load(Ordering::SeqCst),
        hotkey,
        hotkey_options: hotkey::options(),
        monitors: monitors::list(),
        platform_supported: cfg!(windows),
        log_path,
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        launched_minimized: state.launched_minimized,
    }
}

/// Tamaño máximo del registro; al pasarlo se guarda una sola copia anterior (`.1.log`).
const LOG_MAX_BYTES: u64 = 1024 * 1024;

fn append_log(state: &AppState, line: &str) {
    let path = state.log_path.lock().unwrap().clone();
    if let Some(path) = path {
        if std::fs::metadata(&path).map(|m| m.len() > LOG_MAX_BYTES).unwrap_or(false) {
            let _ = std::fs::rename(&path, path.with_extension("1.log"));
        }
        // La línea se arma entera y se escribe de una sola vez: con `writeln!` directo al archivo
        // salía en varios pedazos y dos hilos que escribían a la vez las entreveraban.
        let text = format!("[{} | +{:.1}s] {}\n", now_unix(), state.started.elapsed().as_secs_f64(), line);
        if let Ok(mut f) = OpenOptions::new().create(true).append(true).open(&path) {
            let _ = f.write_all(text.as_bytes());
        }
    }
}

fn hud(app: &AppHandle, text: impl Into<String>, tone: &str) {
    let state = app.state::<AppState>();
    let _ = app.emit(
        "hud",
        HudMessage { text: text.into(), tone: tone.into(), overlay: state.hud_enabled.load(Ordering::SeqCst) },
    );
}

/// Cambia el estado de control desde cualquier origen (interfaz, bandeja, atajo).
fn set_control(app: &AppHandle, on: bool, source: &'static str) {
    let state = app.state::<AppState>();
    if state.quitting.load(Ordering::SeqCst) {
        return;
    }
    match state.lock.gate(on) {
        control_lock::Gate::Apply => {}
        control_lock::Gate::NeedKey => {
            // no se activa: la interfaz pide la llave (o el PIN) y después llama a unlock_control
            if !state.enabled.load(Ordering::SeqCst) {
                append_log(&state, &format!("activar ({source}): falta la llave de gestos"));
                let _ = app.emit("unlock-request", UnlockRequest { source });
                hud(app, "Mostrá tu llave de gestos para activar", "info");
            }
            return;
        }
        control_lock::Gate::NotReady => {
            hud(app, "La app está iniciando: probá de nuevo en un momento", "info");
            return;
        }
    }
    state.enabled.store(on, Ordering::SeqCst);
    state.executor.set_enabled(on);
    state.lock.applied(on);
    if !on {
        // en pausa no queda la pantalla ampliada
        magnifier::close();
    }
    if let Some(item) = state.toggle_item.lock().unwrap().as_ref() {
        let _ = item.set_text(if on { "Pausar control" } else { "Activar control" });
    }
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        if let Ok(img) = Image::from_bytes(if on { ICON_ACTIVE } else { ICON_PAUSED }) {
            let _ = tray.set_icon(Some(img));
        }
        let hk = state.hotkey_status.lock().unwrap().label.clone();
        let _ = tray.set_tooltip(Some(format!(
            "GestoPuntero — {} ({hk})",
            if on { "Control activo" } else { "En pausa" }
        )));
    }
    append_log(&state, &format!("control {} ({source})", if on { "activado" } else { "pausado" }));
    let _ = app.emit("control-state", ControlState { enabled: on, source });
    hud(app, if on { "Control activo" } else { "En pausa" }, if on { "active" } else { "paused" });
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        let _ = w.show();
        let _ = w.unminimize();
        let _ = w.set_focus();
        let _ = app.emit("window-visibility", true);
    }
}

/// Oculta la configuración en la bandeja. El seguimiento continúa en segundo plano.
fn hide_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN_WINDOW) {
        let _ = w.hide();
        let _ = app.emit("window-visibility", false);
    }
}

fn quit(app: &AppHandle) {
    let state = app.state::<AppState>();
    if state.quitting.swap(true, Ordering::SeqCst) {
        return;
    }
    state.enabled.store(false, Ordering::SeqCst);
    state.executor.set_enabled(false);
    state.executor.release_all_blocking(Duration::from_millis(300));
    magnifier::shutdown();
    if let Some(svc) = state.hotkey_service.get() {
        svc.stop();
    }
    append_log(&state, "salida solicitada: botones liberados");
    let _ = app.emit("app-quitting", ());
    let handle = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(400));
        handle.exit(0);
    });
}

// ───────────────────────── acciones de sistema ─────────────────────────

fn short(s: &str, n: usize) -> String {
    if s.chars().count() <= n {
        s.to_string()
    } else {
        format!("{}…", s.chars().take(n).collect::<String>())
    }
}

fn spawn_system_thread(app: AppHandle, rx: Receiver<SysMsg>) {
    std::thread::Builder::new()
        .name("system-actions".into())
        .spawn(move || {
            #[cfg(windows)]
            unsafe {
                let _ = windows::Win32::System::WinRT::RoInitialize(windows::Win32::System::WinRT::RO_INIT_MULTITHREADED);
            }
            #[cfg(windows)]
            let mut media_ctl = {
                let st = app.state::<AppState>();
                let mut m = media::MediaController::new(st.muted_store.lock().unwrap().clone());
                let n = m.restore_after_crash();
                if n > 0 {
                    append_log(&st, &format!("se devolvió el sonido a {n} app(s) que quedaron silenciadas"));
                }
                m
            };
            for msg in rx {
                let state = app.state::<AppState>();
                match msg {
                    SysMsg::Action(SystemAction::MediaToggle) => {
                        #[cfg(windows)]
                        {
                            let (text, tone) = match media_ctl.toggle(state.mute_others.load(Ordering::SeqCst)) {
                                Ok(media::MediaOutcome::Paused(n)) => (format!("Pausado: {}", n.join(", ")), "ok"),
                                Ok(media::MediaOutcome::Resumed(n)) => (format!("Reanudado: {}", n.join(", ")), "ok"),
                                Ok(media::MediaOutcome::Nothing) => ("No hay multimedia sonando".to_string(), "info"),
                                Err(e) => (e, "warn"),
                            };
                            append_log(&state, &format!("aplauso → {text}"));
                            hud(&app, text, tone);
                        }
                        #[cfg(not(windows))]
                        hud(&app, "Aplauso detectado (multimedia solo en Windows)", "info");
                    }
                    SysMsg::Action(SystemAction::FullscreenToggle) => {
                        #[cfg(windows)]
                        {
                            let (text, tone) = match fullscreen::toggle_fullscreen() {
                                Ok(title) => (format!("Pantalla completa: {}", short(&title, 40)), "ok"),
                                Err(e) => (e, "warn"),
                            };
                            append_log(&state, &format!("marco → {text}"));
                            hud(&app, text, tone);
                        }
                        #[cfg(not(windows))]
                        hud(&app, "Marco detectado (pantalla completa solo en Windows)", "info");
                    }
                    SysMsg::Action(SystemAction::Volume(steps)) => {
                        #[cfg(windows)]
                        match volume::change(steps) {
                            Ok(v) => {
                                let bar = "▮".repeat((v.percent as usize).div_ceil(10));
                                let text = if v.muted {
                                    format!("🔇 Volumen {} % (silenciado)", v.percent)
                                } else {
                                    format!("🔊 Volumen {} %  {bar}", v.percent)
                                };
                                hud(&app, text, "info");
                            }
                            Err(e) => {
                                append_log(&state, &format!("perilla de volumen → {e}"));
                                hud(&app, e, "warn");
                            }
                        }
                        #[cfg(not(windows))]
                        hud(&app, format!("Volumen {steps:+} (solo en Windows)"), "info");
                    }
                    SysMsg::Notice(ExecutorNotice::PhysicalTakeover) => {
                        hud(&app, "Mouse físico en uso: los gestos esperan", "info");
                    }
                    SysMsg::Notice(ExecutorNotice::WatchdogRelease) => {
                        append_log(&state, "perro guardián: botón liberado por falta de señal");
                        hud(&app, "Se soltó el botón: se perdió la señal de la cámara", "warn");
                    }
                }
            }
        })
        .ok();
}

// ───────────────────────────── comandos ─────────────────────────────

// Los comandos son `async`: Tauri los ejecuta fuera del hilo principal. Así el cursor no se
// traba mientras el hilo principal está ocupado (menú de la bandeja abierto, ventana arrastrándose).

#[tauri::command]
async fn execute_actions(actions: Vec<Action>, state: State<'_, AppState>) -> Result<(), String> {
    // Un lote vacío es un latido: mantiene vivo el perro guardián del botón.
    state.executor.submit(actions);
    Ok(())
}

#[tauri::command]
async fn set_control_enabled(enabled: bool, app: AppHandle) -> AppSnapshot {
    set_control(&app, enabled, "ui");
    snapshot(&app)
}

/// La interfaz avisa si hay llave de gestos (al iniciar, al crearla y al quitarla).
#[tauri::command]
fn set_lock_configured(configured: bool, state: State<'_, AppState>) {
    state.lock.set_configured(configured, state.enabled.load(Ordering::SeqCst));
}

/// La interfaz comprobó la llave o el PIN: activa el control.
#[tauri::command]
async fn unlock_control(app: AppHandle) -> AppSnapshot {
    app.state::<AppState>().lock.unlock();
    set_control(&app, true, "llave");
    snapshot(&app)
}

#[tauri::command]
async fn get_app_state(app: AppHandle) -> AppSnapshot {
    snapshot(&app)
}

#[tauri::command]
fn get_monitors() -> Vec<MonitorInfo> {
    monitors::list()
}

#[tauri::command]
async fn set_hotkey(id: String, app: AppHandle) -> Result<HotkeyStatus, String> {
    let state = app.state::<AppState>();
    let preset = hotkey::preset(&id).ok_or_else(|| format!("Atajo desconocido: {id}"))?;
    let result = match state.hotkey_service.get() {
        Some(svc) => svc.change(preset),
        None => Err("El servicio de atajos no está disponible.".into()),
    };
    let status = HotkeyStatus {
        id: preset.id.into(),
        label: preset.label.into(),
        registered: result.is_ok(),
        error: result.err(),
    };
    *state.hotkey_status.lock().unwrap() = status.clone();
    append_log(&state, &format!("atajo {} registrado={}", status.label, status.registered));
    let on = state.enabled.load(Ordering::SeqCst);
    if let Some(tray) = app.tray_by_id(TRAY_ID) {
        let _ = tray.set_tooltip(Some(format!(
            "GestoPuntero — {} ({})",
            if on { "Control activo" } else { "En pausa" },
            status.label
        )));
    }
    Ok(status)
}

#[tauri::command]
fn set_physical_priority(on: bool, state: State<'_, AppState>) {
    state.executor.set_physical_priority(on);
}

#[tauri::command]
fn get_foreground_app() -> Option<foreground::ForegroundApp> {
    foreground::current()
}

#[tauri::command]
fn set_mute_others(on: bool, state: State<'_, AppState>) {
    state.mute_others.store(on, Ordering::SeqCst);
}

#[tauri::command]
fn set_hud_enabled(on: bool, state: State<'_, AppState>) {
    state.hud_enabled.store(on, Ordering::SeqCst);
}

#[tauri::command]
async fn hud_message(text: String, tone: String, app: AppHandle) {
    hud(&app, text, &tone);
}

/// Muestra u oculta la mini-cámara y la excluye (o no) de las capturas de pantalla.
#[tauri::command]
fn set_minicam(visible: bool, exclude_capture: bool, app: AppHandle) {
    let Some(w) = app.get_webview_window(MINICAM_WINDOW) else { return };
    #[cfg(windows)]
    if let Ok(hwnd) = w.hwnd() {
        if !win::exclude_from_capture(hwnd.0, exclude_capture) && exclude_capture {
            append_log(&app.state::<AppState>(), "mini-cámara: Windows no permite excluirla de las capturas");
        }
    }
    #[cfg(not(windows))]
    let _ = exclude_capture;
    let _ = if visible { w.show() } else { w.hide() };
}

/// La X de la mini-cámara: la oculta y avisa a la configuración para que apague el ajuste.
#[tauri::command]
fn minicam_close(app: AppHandle) {
    if let Some(w) = app.get_webview_window(MINICAM_WINDOW) {
        let _ = w.hide();
    }
    let _ = app.emit_to(MAIN_WINDOW, "minicam-closed", ());
}

/// Muestra u oculta el teclado en pantalla (en el monitor del cursor).
#[tauri::command]
fn keyboard_show(on: bool, app: AppHandle) -> keyboard::KeyboardPlacement {
    keyboard::show(&app, on, keyboard::is_top())
}

/// Abre el teclado porque el foco entró en un campo de texto: en el monitor del campo y sin taparlo.
#[tauri::command]
fn keyboard_show_for_field(app: AppHandle) -> keyboard::KeyboardPlacement {
    #[cfg(windows)]
    let field = text_focus::last_field();
    #[cfg(not(windows))]
    let field = None;
    keyboard::show_for_field(&app, field)
}

/// Prende o apaga el aviso de «el foco entró en un campo de texto» (evento `text-focus`).
#[tauri::command]
fn set_text_focus_watch(on: bool, app: AppHandle) {
    #[cfg(windows)]
    text_focus::set(on, &app);
    #[cfg(not(windows))]
    let _ = (on, app);
}

/// Prende o apaga el imán universal (evento `ui-magnet` con el control tocable cerca del cursor).
#[tauri::command]
fn set_ui_magnet(on: bool, app: AppHandle) {
    ui_magnet::set(on, &app);
}

/// ⇅ del teclado: lo pasa arriba o abajo del monitor.
#[tauri::command]
fn keyboard_flip(app: AppHandle) -> keyboard::KeyboardPlacement {
    keyboard::set_top(!keyboard::is_top());
    keyboard::show(&app, true, keyboard::is_top())
}

/// Escribe texto en la app que tiene el foco. Lo escrito no se registra en ningún lado.
#[tauri::command]
fn keyboard_type(text: String, app: AppHandle) {
    #[cfg(windows)]
    if let Err(e) = input_exec::send_text(&text) {
        append_log(&app.state::<AppState>(), &format!("teclado: {e}"));
        hud(&app, "No se pudo escribir en esa ventana (¿es de administrador?)", "warn");
    }
    #[cfg(not(windows))]
    let _ = (text, app);
}

#[tauri::command]
fn keyboard_key(key: input_exec::EditKey, app: AppHandle) {
    #[cfg(windows)]
    if let Err(e) = input_exec::send_edit_key(key) {
        append_log(&app.state::<AppState>(), &format!("teclado: {e}"));
    }
    #[cfg(not(windows))]
    let _ = (key, app);
}

#[tauri::command]
async fn set_autostart(on: bool, app: AppHandle) -> Result<bool, String> {
    let al = app.autolaunch();
    let r = if on { al.enable() } else { al.disable() };
    r.map_err(|e| format!("No se pudo cambiar el inicio con Windows: {e}"))?;
    Ok(al.is_enabled().unwrap_or(on))
}

#[tauri::command]
async fn release_all(state: State<'_, AppState>) -> Result<(), String> {
    state.executor.release_all();
    Ok(())
}

#[tauri::command]
fn hide_to_tray(app: AppHandle) {
    hide_main(&app);
}

#[tauri::command]
fn quit_app(app: AppHandle) {
    quit(&app);
}

#[tauri::command]
async fn log_diagnostic(line: String, state: State<'_, AppState>) -> Result<(), String> {
    append_log(&state, &line);
    Ok(())
}

#[tauri::command]
async fn get_diagnostics(state: State<'_, AppState>) -> Result<Diagnostics, String> {
    let now = Instant::now();
    let stats = state.executor.stats();
    let mut last = state.last_stats.lock().unwrap();
    let dt = now.duration_since(last.0).as_secs_f64().max(1e-3);
    let bps = (stats.batches.saturating_sub(last.1.batches)) as f64 / dt;
    *last = (now, stats);
    Ok(Diagnostics { stats, batches_per_sec: bps, uptime_sec: state.started.elapsed().as_secs_f64() })
}

/// Carpeta de las muestras de gestos: Documentos\GestoPuntero\muestras.
fn samples_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path()
        .document_dir()
        .map(|d| d.join("GestoPuntero").join("muestras"))
        .map_err(|e| format!("no se encontró la carpeta Documentos: {e}"))
}

/// Tope del archivo de muestras (una grabación completa pesa ~0,5 MB).
const SAMPLES_MAX_BYTES: usize = 20 * 1024 * 1024;

/// Guarda las muestras del grabador (solo coordenadas de la mano, nunca imagen) y devuelve la ruta.
#[tauri::command]
async fn save_samples(name: String, json: String, app: AppHandle) -> Result<String, String> {
    // el nombre viene armado por la app, pero igual se limpia: nada de rutas ni caracteres raros
    let safe: String = name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
        .take(64)
        .collect();
    if safe.is_empty() {
        return Err("nombre de archivo inválido".into());
    }
    if json.len() > SAMPLES_MAX_BYTES {
        return Err("las muestras son demasiado grandes".into());
    }
    let dir = samples_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("no se pudo crear {}: {e}", dir.display()))?;
    let path = dir.join(format!("{safe}.json"));
    std::fs::write(&path, json).map_err(|e| format!("no se pudo guardar {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().into_owned())
}

/// Abre la carpeta de muestras en el Explorador.
#[tauri::command]
fn open_samples_folder(app: AppHandle) -> Result<(), String> {
    let dir = samples_dir(&app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    std::process::Command::new("explorer").arg(&dir).spawn().map_err(|e| e.to_string())?;
    Ok(())
}

// ───────────────────────────── arranque ─────────────────────────────

fn build_tray(app: &tauri::App) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Abrir configuración", true, None::<&str>)?;
    let toggle = MenuItem::with_id(app, "toggle", "Activar control", true, None::<&str>)?;
    let keyboard = MenuItem::with_id(app, "keyboard", "Mostrar u ocultar el teclado", true, None::<&str>)?;
    let minicam = MenuItem::with_id(app, "minicam", "Mostrar u ocultar la mini-cámara", true, None::<&str>)?;
    let sep = PredefinedMenuItem::separator(app)?;
    let exit = MenuItem::with_id(app, "quit", "Salir", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &toggle, &keyboard, &minicam, &sep, &exit])?;
    *app.state::<AppState>().toggle_item.lock().unwrap() = Some(toggle);

    let label = app.state::<AppState>().hotkey_status.lock().unwrap().label.clone();
    TrayIconBuilder::with_id(TRAY_ID)
        .icon(Image::from_bytes(ICON_PAUSED)?)
        .tooltip(format!("GestoPuntero — En pausa ({label})"))
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main(app),
            "toggle" => {
                let on = !app.state::<AppState>().enabled.load(Ordering::SeqCst);
                set_control(app, on, "tray");
            }
            // El ajuste vive en la configuración (se guarda allá): ella decide y vuelve a llamar.
            "keyboard" => {
                let _ = app.emit_to(MAIN_WINDOW, "keyboard-toggle", ());
            }
            "minicam" => {
                let _ = app.emit_to(MAIN_WINDOW, "minicam-toggle", ());
            }
            "quit" => quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main(tray.app_handle());
            }
        })
        .build(app)?;
    Ok(())
}

/// Coloca el indicador abajo al centro del monitor principal.
fn position_hud(app: &AppHandle) {
    let Some(w) = app.get_webview_window(HUD_WINDOW) else { return };
    if let Ok(Some(m)) = app.primary_monitor() {
        let scale = m.scale_factor();
        let (mw, mh) = (m.size().width as f64, m.size().height as f64);
        let (hw, hh) = (HUD_W * scale, HUD_H * scale);
        let x = m.position().x as f64 + (mw - hw) / 2.0;
        let y = m.position().y as f64 + mh - hh - 110.0 * scale;
        let _ = w.set_position(tauri::PhysicalPosition::new(x.round() as i32, y.round() as i32));
    }
}

/// Mini-cámara: área calibrada y mano, siempre arriba y sin tomar el foco, pero (a diferencia del
/// indicador) recibe clics para cerrarla y arrastrarla. Nace oculta, arriba a la derecha del
/// monitor principal; la ventana recuerda dónde la dejaste.
fn build_minicam(app: &tauri::App) -> tauri::Result<()> {
    let mut b = WebviewWindowBuilder::new(app, MINICAM_WINDOW, WebviewUrl::App("minicam.html".into()))
        .title("GestoPuntero — mini-cámara")
        .inner_size(MINICAM_W, MINICAM_H)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false)
        .visible(false)
        .additional_browser_args(BROWSER_ARGS);
    if let Ok(Some(m)) = app.primary_monitor() {
        let scale = m.scale_factor();
        let x = (m.position().x as f64 + m.size().width as f64) / scale - MINICAM_W - 24.0;
        let y = m.position().y as f64 / scale + 24.0;
        b = b.position(x, y);
    }
    b.build()?;
    Ok(())
}

/// Indicador flotante: transparente, siempre visible, no toma el foco y deja pasar los clics.
fn build_hud(app: &tauri::App) -> tauri::Result<()> {
    let w = WebviewWindowBuilder::new(app, HUD_WINDOW, WebviewUrl::App("hud.html".into()))
        .title("GestoPuntero — indicador")
        .inner_size(HUD_W, HUD_H)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false)
        .visible(true)
        .additional_browser_args(BROWSER_ARGS)
        .build()?;
    let _ = w.set_ignore_cursor_events(true);
    position_hud(app.handle());
    Ok(())
}

pub fn run() {
    #[cfg(windows)]
    win::disable_power_throttling();

    let physical = Arc::new(PhysicalActivity::default());
    let (sys_tx, sys_rx): (Sender<SysMsg>, Receiver<SysMsg>) = mpsc::channel();
    let tx_action = sys_tx.clone();
    let tx_notice = sys_tx;
    let executor = Executor::spawn_with(
        input_exec::platform_injector(),
        ExecutorConfig::default(),
        ExecutorHooks {
            physical: Some(physical.clone()),
            on_system: Some(Box::new(move |a| {
                let _ = tx_action.send(SysMsg::Action(a));
            })),
            on_notice: Some(Box::new(move |n| {
                let _ = tx_notice.send(SysMsg::Notice(n));
            })),
        },
    );

    let initial = hotkey::preset(hotkey::DEFAULT_PRESET).expect("atajo por defecto");
    let launched_minimized = std::env::args().any(|a| a == "--minimized");
    let state = AppState {
        executor,
        enabled: AtomicBool::new(false), // la app arranca en pausa
        quitting: AtomicBool::new(false),
        hud_enabled: AtomicBool::new(true),
        mute_others: AtomicBool::new(true),
        muted_store: Mutex::new(None),
        hotkey_status: Mutex::new(HotkeyStatus {
            id: initial.id.into(),
            label: initial.label.into(),
            registered: false,
            error: None,
        }),
        hotkey_service: OnceLock::new(),
        toggle_item: Mutex::new(None),
        log_path: Mutex::new(None),
        started: Instant::now(),
        last_stats: Mutex::new((
            Instant::now(),
            StatsSnapshot {
                batches: 0,
                events: 0,
                injection_errors: 0,
                watchdog_releases: 0,
                physical_drops: 0,
                left_down: false,
                switcher_open: false,
            },
        )),
        launched_minimized,
        sys_rx: Mutex::new(Some(sys_rx)),
        physical,
        lock: control_lock::ControlLock::default(),
    };

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| show_main(app)))
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        // Cámara (gestos) y micrófono (golpes de aplauso, opcional) se usan solo localmente:
        // los concedemos sin el diálogo de WebView2. Windows igual puede negarlos desde Privacidad.
        .on_permission_request(|_webview, kind| match kind {
            PermissionKind::Camera | PermissionKind::Microphone => PermissionResponse::Allow,
            _ => PermissionResponse::Default,
        })
        .manage(state)
        .invoke_handler(tauri::generate_handler![
            execute_actions,
            set_control_enabled,
            set_lock_configured,
            unlock_control,
            get_app_state,
            get_monitors,
            set_hotkey,
            set_physical_priority,
            set_hud_enabled,
            set_mute_others,
            get_foreground_app,
            cursor_overlay::dwell_indicator,
            cursor_overlay::cursor_halo,
            magnifier::set_magnifier,
            set_minicam,
            minicam_close,
            keyboard_show,
            keyboard_show_for_field,
            set_text_focus_watch,
            set_ui_magnet,
            keyboard_flip,
            keyboard_type,
            keyboard_key,
            hud_message,
            set_autostart,
            release_all,
            hide_to_tray,
            quit_app,
            log_diagnostic,
            get_diagnostics,
            save_samples,
            open_samples_folder,
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            let state = app.state::<AppState>();

            if let Ok(dir) = app.path().app_log_dir() {
                let _ = std::fs::create_dir_all(&dir);
                *state.log_path.lock().unwrap() = Some(dir.join("diagnostico.log"));
            }
            append_log(&state, "inicio de la aplicación (en pausa)");
            if let Ok(dir) = app.path().app_data_dir() {
                let _ = std::fs::create_dir_all(&dir);
                *state.muted_store.lock().unwrap() = Some(dir.join("apps-silenciadas.txt"));
            }

            if let Some(rx) = state.sys_rx.lock().unwrap().take() {
                spawn_system_thread(handle.clone(), rx);
            }
            #[cfg(windows)]
            mousehook::start(state.physical.clone());

            // Atajo global
            let hk_handle = handle.clone();
            let (svc, res) = HotkeyService::start(initial, move || {
                let on = !hk_handle.state::<AppState>().enabled.load(Ordering::SeqCst);
                set_control(&hk_handle, on, "hotkey");
            });
            let _ = state.hotkey_service.set(svc);
            {
                let mut st = state.hotkey_status.lock().unwrap();
                st.registered = res.is_ok();
                st.error = res.err();
                append_log(&state, &format!("atajo {} registrado={}", st.label, st.registered));
            }

            build_tray(app)?;
            if let Err(e) = build_hud(app) {
                append_log(&state, &format!("no se pudo crear el indicador en pantalla: {e}"));
            }
            if let Err(e) = cursor_overlay::build(app, BROWSER_ARGS) {
                append_log(&state, &format!("no se pudo crear el cursor visible: {e}"));
            }
            if let Err(e) = keyboard::build(app, BROWSER_ARGS) {
                append_log(&state, &format!("no se pudo crear el teclado en pantalla: {e}"));
            }
            if let Err(e) = build_minicam(app) {
                append_log(&state, &format!("no se pudo crear la mini-cámara: {e}"));
            }

            // Monitores: avisar a la interfaz y reubicar el indicador cuando cambian.
            let mon_handle = handle.clone();
            monitors::watch(move |list| {
                let st = mon_handle.state::<AppState>();
                append_log(&st, &format!("monitores cambiaron: {}", list.len()));
                position_hud(&mon_handle);
                let _ = mon_handle.emit("monitors-changed", list);
            });

            // App al frente, para los perfiles por aplicación.
            let fg_handle = handle.clone();
            foreground::watch(move |app| {
                let _ = fg_handle.emit_to(MAIN_WINDOW, "foreground-app", app);
            });

            // La ventana se crea oculta: así, al iniciar con Windows en la bandeja, no aparece
            // ni un instante. Solo se muestra si no se pidió arrancar minimizado.
            if !state.launched_minimized {
                show_main(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != MAIN_WINDOW {
                return;
            }
            if let WindowEvent::CloseRequested { api, .. } = event {
                // Cerrar la ventana la envía a la bandeja: el control sigue activo.
                let state = window.state::<AppState>();
                if !state.quitting.load(Ordering::SeqCst) {
                    api.prevent_close();
                    hide_main(window.app_handle());
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error al iniciar GestoPuntero");

    app.run(|app, event| match event {
        RunEvent::ExitRequested { api, code, .. } => {
            if code.is_none() && !app.state::<AppState>().quitting.load(Ordering::SeqCst) {
                api.prevent_exit();
            }
        }
        RunEvent::Exit => {
            let state = app.state::<AppState>();
            state.executor.set_enabled(false);
            state.executor.release_all_blocking(Duration::from_millis(300));
            // Devolver el sonido a lo que silenció el aplauso.
            #[cfg(windows)]
            {
                let store = state.muted_store.lock().unwrap().clone();
                if store.as_ref().is_some_and(|p| p.exists()) {
                    audio_sessions::AudioSessions::new(store).restore_after_crash();
                }
            }
        }
        _ => {}
    });
}
