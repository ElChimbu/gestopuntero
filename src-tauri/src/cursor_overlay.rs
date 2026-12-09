//! Cursor visible: una ventana transparente, siempre arriba y que deja pasar los clics, centrada en
//! el cursor real. Dibuja un halo grande (estado del control y qué tan cerca está el clic) y el anillo
//! del clic por permanencia y de la perilla. Un hilo la mueve con el cursor a ~60 Hz, así sigue al
//! puntero aunque la cámara vaya a 13–15 cuadros por segundo; con el halo apagado y sin anillo no
//! hace nada (un `GetCursorPos` cada 16 ms no se nota).

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

/// La etiqueta sigue siendo «dwell» (la usan los permisos de la ventana).
pub(crate) const WINDOW: &str = "dwell";
/// lado de la ventana (píxeles lógicos): entra el halo más grande con su borde
const SIZE: f64 = 176.0;

/// el halo está visible (el control activo con la mano a la vista)
static HALO_ON: AtomicBool = AtomicBool::new(false);
/// el anillo de permanencia o de la perilla está contando
static RING_ON: AtomicBool = AtomicBool::new(false);
/// para no mandar el mismo estado dos veces seguidas
static LAST_KEY: AtomicU32 = AtomicU32::new(u32::MAX);

pub(crate) fn build(app: &tauri::App, browser_args: &str) -> tauri::Result<()> {
    let w = WebviewWindowBuilder::new(app, WINDOW, WebviewUrl::App("dwell.html".into()))
        .title("GestoPuntero — cursor")
        .inner_size(SIZE, SIZE)
        .decorations(false)
        .transparent(true)
        .shadow(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .focused(false)
        .focusable(false)
        .visible(true)
        .position(-10000.0, -10000.0)
        .additional_browser_args(browser_args)
        .build()?;
    let _ = w.set_ignore_cursor_events(true);
    spawn_follower(app.handle().clone());
    Ok(())
}

/// Centra la ventana en el cursor; `last` evita moverla si el cursor no se movió.
fn follow(app: &AppHandle, last: &mut (i32, i32)) {
    #[cfg(windows)]
    {
        let Some(w) = app.get_webview_window(WINDOW) else { return };
        let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
        if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) } == 0 {
            return;
        }
        if (pt.x, pt.y) == *last {
            return;
        }
        *last = (pt.x, pt.y);
        let size = w.outer_size().map(|s| (s.width as i32, s.height as i32)).unwrap_or((176, 176));
        let _ = w.set_position(tauri::PhysicalPosition::new(pt.x - size.0 / 2, pt.y - size.1 / 2));
    }
    #[cfg(not(windows))]
    {
        let _ = (app, last);
    }
}

fn spawn_follower(app: AppHandle) {
    let _ = std::thread::Builder::new().name("cursor-visible".into()).spawn(move || {
        let mut last = (i32::MIN, i32::MIN);
        loop {
            std::thread::sleep(Duration::from_millis(16));
            if HALO_ON.load(Ordering::Relaxed) || RING_ON.load(Ordering::Relaxed) {
                follow(&app, &mut last);
            } else {
                // al volver a mostrarse, se recoloca aunque el cursor no se haya movido
                last = (i32::MIN, i32::MIN);
            }
        }
    });
}

/// Avance del clic por permanencia o de la perilla (0..1).
/// Síncrono a propósito: no bloquea y así las invocaciones se atienden en orden; siendo `async`
/// podían reordenarse y dejar el anillo dibujado.
#[tauri::command]
pub(crate) fn dwell_indicator(progress: f64, app: AppHandle) {
    let p = if progress.is_finite() { progress.clamp(0.0, 1.0) } else { 0.0 };
    let was = RING_ON.swap(p > 0.0, Ordering::Relaxed);
    if p > 0.0 && !was {
        // que el anillo aparezca ya centrado, sin esperar al hilo
        follow(&app, &mut (i32::MIN, i32::MIN));
    }
    let _ = app.emit_to(WINDOW, "dwell", p);
}

#[derive(Clone, Serialize)]
struct Halo {
    state: &'static str,
    approach: f64,
    size: f64,
}

/// Estado del halo. `state`: «hidden», «point» (libre), «press» (botón apretado o arrastre),
/// «scroll» o «lost» (sin mano un momento). `approach` (0..1): qué tan cerca está el clic.
/// `size`: escala del halo (0,5–2). Síncrono por la misma razón que `dwell_indicator`.
#[tauri::command]
pub(crate) fn cursor_halo(state: String, approach: f64, size: f64, app: AppHandle) {
    let (state, idx): (&'static str, u32) = match state.as_str() {
        "point" => ("point", 1),
        "press" => ("press", 2),
        "scroll" => ("scroll", 3),
        "lost" => ("lost", 4),
        _ => ("hidden", 0),
    };
    let approach = if approach.is_finite() { approach.clamp(0.0, 1.0) } else { 0.0 };
    let size = if size.is_finite() { size.clamp(0.5, 2.0) } else { 1.0 };
    // clave compacta: estado, acercamiento en 5 % y tamaño en 5 %
    let key = (idx << 16) | (((approach * 20.0).round() as u32) << 8) | (size * 20.0).round() as u32;
    let on = state != "hidden";
    let was = HALO_ON.swap(on, Ordering::Relaxed);
    if on && !was {
        follow(&app, &mut (i32::MIN, i32::MIN));
    }
    if LAST_KEY.swap(key, Ordering::Relaxed) == key {
        return;
    }
    let _ = app.emit_to(WINDOW, "halo", Halo { state, approach, size });
}
