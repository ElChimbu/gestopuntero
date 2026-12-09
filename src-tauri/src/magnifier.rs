//! Lupa de precisión: la lupa de pantalla completa de Windows (Magnification API), manejada desde
//! un hilo propio (la API se usa siempre desde el mismo hilo). No captura ni guarda imagen: le pide
//! a Windows que muestre ampliada una zona del escritorio.
//!
//! El motor la abre con el cursor quieto y la repite en cada cuadro mientras sigue abierta. Si deja
//! de llegar (`STALE`: worker trabado, la app se colgó), el hilo la cierra solo, igual que el perro
//! guardián del botón. Al salir de la app se cierra y se libera la API.

use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::atomic::Ordering;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Deserialize;

/// sin pedidos durante este tiempo, la lupa abierta se cierra sola
const STALE: Duration = Duration::from_millis(800);

/// Zona del escritorio virtual (0..1) y aumento, como la manda el motor.
#[derive(Clone, Copy, Debug, Deserialize, PartialEq)]
pub(crate) struct View {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub level: f64,
}

enum Cmd {
    Set(View),
    Off,
    /// cerrar, liberar la API y avisar por el canal
    Quit(Sender<()>),
}

static TX: OnceLock<Mutex<Sender<Cmd>>> = OnceLock::new();

fn sender() -> Sender<Cmd> {
    TX.get_or_init(|| {
        let (tx, rx) = mpsc::channel();
        let _ = std::thread::Builder::new().name("lupa".into()).spawn(move || run(rx));
        Mutex::new(tx)
    })
    .lock()
    .map(|t| t.clone())
    .unwrap_or_else(|e| e.into_inner().clone())
}

/// Aumento válido y offset en píxeles (esquina de la zona) para un escritorio virtual dado
/// (`vx`, `vy`: origen; `vw`, `vh`: tamaño). Puro, para poder probarlo.
pub(crate) fn transform(v: &View, vx: i32, vy: i32, vw: i32, vh: i32) -> Option<(f32, i32, i32)> {
    let ok = [v.x, v.y, v.w, v.h, v.level].iter().all(|n| n.is_finite());
    if !ok || v.level < 1.0 {
        return None;
    }
    let level = v.level.clamp(1.0, 4.0);
    let ox = vx as f64 + v.x.clamp(0.0, 1.0) * vw as f64;
    let oy = vy as f64 + v.y.clamp(0.0, 1.0) * vh as f64;
    Some((level as f32, ox.round() as i32, oy.round() as i32))
}

fn run(rx: Receiver<Cmd>) {
    let mut os = Os::default();
    let mut last: Option<Instant> = None;
    loop {
        match rx.recv_timeout(Duration::from_millis(200)) {
            Ok(Cmd::Set(v)) => {
                if os.apply(&v) {
                    last = Some(Instant::now());
                } else {
                    os.reset();
                    last = None;
                }
            }
            Ok(Cmd::Off) => {
                os.reset();
                last = None;
            }
            Ok(Cmd::Quit(done)) => {
                os.reset();
                os.uninit();
                let _ = done.send(());
                return;
            }
            Err(RecvTimeoutError::Timeout) => {
                if last.is_some_and(|t| t.elapsed() >= STALE) {
                    os.reset();
                    last = None;
                }
            }
            Err(RecvTimeoutError::Disconnected) => {
                os.reset();
                os.uninit();
                return;
            }
        }
    }
}

#[derive(Default)]
struct Os {
    init: bool,
    zoomed: bool,
}

#[cfg(windows)]
impl Os {
    fn apply(&mut self, v: &View) -> bool {
        use windows_sys::Win32::UI::Magnification::{MagInitialize, MagSetFullscreenTransform};
        use windows_sys::Win32::UI::WindowsAndMessaging::{
            GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN,
        };
        if !self.init {
            self.init = unsafe { MagInitialize() } != 0;
            if !self.init {
                return false;
            }
        }
        let (vx, vy, vw, vh) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN),
                GetSystemMetrics(SM_CYVIRTUALSCREEN),
            )
        };
        let Some((level, ox, oy)) = transform(v, vx, vy, vw, vh) else { return false };
        let ok = unsafe { MagSetFullscreenTransform(level, ox, oy) } != 0;
        self.zoomed = ok;
        ok
    }

    fn reset(&mut self) {
        if self.init && self.zoomed {
            unsafe { windows_sys::Win32::UI::Magnification::MagSetFullscreenTransform(1.0, 0, 0) };
        }
        self.zoomed = false;
    }

    fn uninit(&mut self) {
        if self.init {
            unsafe { windows_sys::Win32::UI::Magnification::MagUninitialize() };
        }
        self.init = false;
    }
}

#[cfg(not(windows))]
impl Os {
    fn apply(&mut self, _v: &View) -> bool {
        false
    }
    fn reset(&mut self) {}
    fn uninit(&mut self) {}
}

/// Abre o mueve la lupa (`Some`) o la cierra (`None`). Con el control en pausa o saliendo no
/// se abre (un cuadro viejo que llega tarde no vuelve a ampliar la pantalla).
#[tauri::command]
pub(crate) fn set_magnifier(view: Option<View>, state: tauri::State<'_, crate::AppState>) {
    let live = state.enabled.load(Ordering::SeqCst) && !state.quitting.load(Ordering::SeqCst);
    let _ = sender().send(match view {
        Some(v) if live => Cmd::Set(v),
        _ => Cmd::Off,
    });
}

/// Cierra la lupa si está abierta (sin crear el hilo si nunca se usó).
pub(crate) fn close() {
    if let Some(tx) = TX.get() {
        let _ = tx.lock().map(|t| t.send(Cmd::Off));
    }
}

/// Al salir: cierra la lupa y libera la API (espera un momento a que el hilo lo haga).
pub(crate) fn shutdown() {
    let Some(tx) = TX.get() else { return };
    let (done_tx, done_rx) = mpsc::channel();
    let sent = tx.lock().map(|t| t.send(Cmd::Quit(done_tx)).is_ok()).unwrap_or(false);
    if sent {
        let _ = done_rx.recv_timeout(Duration::from_millis(500));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(x: f64, y: f64, level: f64) -> View {
        View { x, y, w: 1.0 / level, h: 1.0 / level, level }
    }

    #[test]
    fn la_zona_pasa_a_pixeles_del_escritorio_virtual() {
        // un monitor a la izquierda del principal: el escritorio virtual empieza en x negativo
        let t = transform(&view(0.5, 0.25, 2.0), -1920, 0, 3840, 1080).unwrap();
        assert_eq!(t, (2.0, 0, 270));
    }

    #[test]
    fn aumento_fuera_de_rango_o_valores_rotos() {
        assert_eq!(transform(&view(0.0, 0.0, 9.0), 0, 0, 1920, 1080).unwrap().0, 4.0);
        assert!(transform(&view(0.0, 0.0, 0.5), 0, 0, 1920, 1080).is_none());
        assert!(transform(&view(f64::NAN, 0.0, 2.0), 0, 0, 1920, 1080).is_none());
    }
}
