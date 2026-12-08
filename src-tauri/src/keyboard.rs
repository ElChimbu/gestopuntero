//! Teclado en pantalla: ventana siempre arriba que recibe clics (del mouse o de los gestos) pero
//! nunca toma el foco, así las letras llegan a la app donde estás escribiendo.
//!
//! Se ubica abajo (o arriba) del monitor donde está el cursor y le avisa a la configuración su
//! rectángulo en el escritorio virtual: con eso arma el imán de teclas del motor.
//!
//! Privacidad: lo que se escribe no se registra en ningún lado (ni en el registro de diagnóstico).

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::monitors::MonitorInfo;

pub const KEYBOARD_WINDOW: &str = "keyboard";

/// ancho del teclado respecto del monitor
const WIDTH_FRAC: f64 = 0.92;
/// alto del teclado respecto del monitor
const HEIGHT_FRAC: f64 = 0.36;
/// separación del borde (deja ver la barra de tareas), respecto del alto del monitor
const MARGIN_FRAC: f64 = 0.055;

/// Rectángulo en coordenadas del escritorio virtual (0..1).
#[derive(Clone, Copy, Serialize, Debug, PartialEq)]
pub struct NormRect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KeyboardPlacement {
    /// dónde está la ventana; `None` si está oculta
    pub rect: Option<NormRect>,
    pub top: bool,
}

pub fn build(app: &tauri::App, browser_args: &str) -> tauri::Result<()> {
    WebviewWindowBuilder::new(app, KEYBOARD_WINDOW, WebviewUrl::App("keyboard.html".into()))
        .title("GestoPuntero — teclado")
        .inner_size(1200.0, 380.0)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false)
        .visible(false)
        .position(-10000.0, -10000.0)
        .additional_browser_args(browser_args)
        .build()?;
    Ok(())
}

/// Monitor donde está el cursor (o el principal).
fn cursor_monitor(mons: &[MonitorInfo]) -> MonitorInfo {
    #[cfg(windows)]
    {
        let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
        if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) } != 0 {
            if let Some(m) = mons.iter().find(|m| pt.x >= m.x && pt.x < m.x + m.w && pt.y >= m.y && pt.y < m.y + m.h) {
                return m.clone();
            }
        }
    }
    mons.iter().find(|m| m.primary).or(mons.first()).cloned().unwrap_or(MonitorInfo {
        x: 0,
        y: 0,
        w: 1920,
        h: 1080,
        primary: true,
        name: String::new(),
    })
}

/// Rectángulo en píxeles físicos para el teclado en ese monitor.
fn place_on(m: &MonitorInfo, top: bool) -> (i32, i32, i32, i32) {
    let w = (m.w as f64 * WIDTH_FRAC).round() as i32;
    let h = (m.h as f64 * HEIGHT_FRAC).round() as i32;
    let margin = (m.h as f64 * MARGIN_FRAC).round() as i32;
    let x = m.x + (m.w - w) / 2;
    let y = if top { m.y + margin / 2 } else { m.y + m.h - h - margin };
    (x, y, w, h)
}

/// Pasa un rectángulo en píxeles físicos al escritorio virtual (0..1).
pub(crate) fn normalize(mons: &[MonitorInfo], r: (i32, i32, i32, i32)) -> NormRect {
    let x0 = mons.iter().map(|m| m.x).min().unwrap_or(0);
    let y0 = mons.iter().map(|m| m.y).min().unwrap_or(0);
    let x1 = mons.iter().map(|m| m.x + m.w).max().unwrap_or(1920);
    let y1 = mons.iter().map(|m| m.y + m.h).max().unwrap_or(1080);
    let (vw, vh) = (((x1 - x0).max(1)) as f64, ((y1 - y0).max(1)) as f64);
    NormRect {
        x: (r.0 - x0) as f64 / vw,
        y: (r.1 - y0) as f64 / vh,
        w: r.2 as f64 / vw,
        h: r.3 as f64 / vh,
    }
}

/// Muestra (en el monitor del cursor) u oculta el teclado y le avisa a la configuración.
pub fn show(app: &AppHandle, on: bool, top: bool) -> KeyboardPlacement {
    show_on(app, on, top, None)
}

/// Del lado del monitor que no tapa el campo (px físicos: x, y, ancho, alto): arriba si el centro
/// del campo cae donde iría el teclado abajo.
fn top_for_field(m: &MonitorInfo, field: (i32, i32, i32, i32)) -> bool {
    let below = place_on(m, false);
    field.1 + field.3 / 2 >= below.1 - (m.h as f64 * 0.03) as i32
}

fn monitor_at(mons: &[MonitorInfo], x: i32, y: i32) -> Option<MonitorInfo> {
    mons.iter().find(|m| x >= m.x && x < m.x + m.w && y >= m.y && y < m.y + m.h).cloned()
}

/// Lo abre solo porque el foco entró en un campo de texto: en el monitor del campo y sin taparlo.
pub fn show_for_field(app: &AppHandle, field: Option<(i32, i32, i32, i32)>) -> KeyboardPlacement {
    let mons = crate::monitors::list();
    let Some(f) = field else { return show(app, true, is_top()) };
    let Some(m) = monitor_at(&mons, f.0 + f.2 / 2, f.1 + f.3 / 2) else { return show(app, true, is_top()) };
    let top = top_for_field(&m, f);
    set_top(top);
    show_on(app, true, top, Some(m))
}

fn show_on(app: &AppHandle, on: bool, top: bool, monitor: Option<MonitorInfo>) -> KeyboardPlacement {
    let Some(w) = app.get_webview_window(KEYBOARD_WINDOW) else {
        return KeyboardPlacement { rect: None, top };
    };
    let placement = if on {
        let mons = crate::monitors::list();
        let m = monitor.unwrap_or_else(|| cursor_monitor(&mons));
        let r = place_on(&m, top);
        let _ = w.set_size(tauri::PhysicalSize::new(r.2 as u32, r.3 as u32));
        let _ = w.set_position(tauri::PhysicalPosition::new(r.0, r.1));
        let _ = w.show();
        KeyboardPlacement { rect: Some(normalize(&mons, r)), top }
    } else {
        let _ = w.hide();
        KeyboardPlacement { rect: None, top }
    };
    let _ = app.emit_to(crate::MAIN_WINDOW, "keyboard-placement", placement);
    placement
}

static TOP: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Arriba o abajo (lo último que se eligió con ⇅).
pub fn is_top() -> bool {
    TOP.load(std::sync::atomic::Ordering::SeqCst)
}

pub fn set_top(top: bool) {
    TOP.store(top, std::sync::atomic::Ordering::SeqCst);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon() -> MonitorInfo {
        MonitorInfo { x: 0, y: 0, w: 1920, h: 1080, primary: true, name: String::new() }
    }

    #[test]
    fn campo_abajo_pone_el_teclado_arriba() {
        assert!(top_for_field(&mon(), (100, 1000, 600, 30)));
        assert!(top_for_field(&mon(), (100, 700, 600, 30)));
        assert!(!top_for_field(&mon(), (100, 120, 600, 30)));
    }

    #[test]
    fn normaliza_al_escritorio_virtual() {
        let mons = vec![mon(), MonitorInfo { x: 1920, y: 0, w: 1920, h: 1080, primary: false, name: String::new() }];
        let r = normalize(&mons, place_on(&mons[1], false));
        assert!(r.x > 0.5 && r.x + r.w < 1.0);
        assert!(r.y + r.h < 1.0 && r.y > 0.5);
    }
}
