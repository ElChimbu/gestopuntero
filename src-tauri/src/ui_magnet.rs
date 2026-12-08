//! Imán universal: con UI Automation mira qué hay debajo del cursor y alrededor (unas 6 veces por
//! segundo, en este hilo y no en el de los gestos) y, si a pocos píxeles hay un control chico que
//! se puede tocar (botón, enlace, casilla, pestaña, ítem de menú o de lista), le avisa a la
//! configuración su rectángulo. El motor engancha el cursor a su centro cuando la mano va lenta.
//!
//! Privacidad: solo mira el tipo de control y dónde está. Nunca lee textos ni nombres.

use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter};

use crate::keyboard::NormRect;
use crate::monitors::MonitorInfo;

/// cada cuánto se mira debajo del cursor
const PERIOD: Duration = Duration::from_millis(160);
/// distancia de los puntos de alrededor, respecto del alto del monitor (~20 px en 1080)
const RADIUS_FRAC: f64 = 0.019;
/// tamaño máximo del control (fracción del monitor): algo más grande no es «un botón»
const MAX_W_FRAC: f64 = 0.3;
const MAX_H_FRAC: f64 = 0.08;
/// tamaño mínimo en píxeles (elementos fantasma de 0×0 o de 1 px)
const MIN_PX: i32 = 6;

/// Rectángulo en px físicos: x, y, ancho, alto.
pub type Px = (i32, i32, i32, i32);

static WATCHER: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

#[derive(Clone, Serialize, PartialEq)]
struct Target {
    /// el control
    rect: NormRect,
    /// dónde engancha: el control agrandado el radio de búsqueda
    area: NormRect,
}

pub fn radius(m: &MonitorInfo) -> i32 {
    ((m.h as f64 * RADIUS_FRAC).round() as i32).max(8)
}

/// Puntos donde se pregunta qué hay: el cursor y cuatro alrededor.
pub fn sample_points(cx: i32, cy: i32, r: i32) -> [(i32, i32); 5] {
    [(cx, cy), (cx - r, cy), (cx + r, cy), (cx, cy - r), (cx, cy + r)]
}

fn dist_to_rect(px: i32, py: i32, r: Px) -> f64 {
    let dx = (r.0 - px).max(px - (r.0 + r.2)).max(0) as f64;
    let dy = (r.1 - py).max(py - (r.1 + r.3)).max(0) as f64;
    dx.hypot(dy)
}

/// Elige el control más cercano al cursor entre los candidatos (descarta los muy grandes o
/// minúsculos y los que quedan fuera del radio).
pub fn pick(cands: &[Px], cx: i32, cy: i32, m: &MonitorInfo) -> Option<Px> {
    let max_w = (m.w as f64 * MAX_W_FRAC) as i32;
    let max_h = (m.h as f64 * MAX_H_FRAC) as i32;
    let r = radius(m) as f64;
    cands
        .iter()
        .copied()
        .filter(|c| c.2 >= MIN_PX && c.3 >= MIN_PX && c.2 <= max_w && c.3 <= max_h)
        .map(|c| (c, dist_to_rect(cx, cy, c)))
        .filter(|(_, d)| *d <= r)
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .map(|(c, _)| c)
}

#[cfg(windows)]
mod uia {
    use super::Px;
    use windows::core::Result;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::UI::Accessibility::*;

    const CLICKABLE: [UIA_CONTROLTYPE_ID; 10] = [
        UIA_ButtonControlTypeId,
        UIA_HyperlinkControlTypeId,
        UIA_CheckBoxControlTypeId,
        UIA_RadioButtonControlTypeId,
        UIA_TabItemControlTypeId,
        UIA_MenuItemControlTypeId,
        UIA_ListItemControlTypeId,
        UIA_TreeItemControlTypeId,
        UIA_SplitButtonControlTypeId,
        UIA_ComboBoxControlTypeId,
    ];

    /// El control tocable en ese punto: el elemento o uno de sus dos padres (en una página web
    /// el punto suele caer en el texto de adentro del enlace o del botón).
    pub fn clickable_at(uia: &IUIAutomation, walker: &IUIAutomationTreeWalker, x: i32, y: i32) -> Result<Option<Px>> {
        unsafe {
            let mut el = uia.ElementFromPoint(POINT { x, y })?;
            if el.CurrentProcessId()? == std::process::id() as i32 {
                return Ok(None);
            }
            for _ in 0..3 {
                if CLICKABLE.contains(&el.CurrentControlType()?) {
                    if el.CurrentIsOffscreen()?.as_bool() {
                        return Ok(None);
                    }
                    let r = el.CurrentBoundingRectangle()?;
                    return Ok(Some((r.left, r.top, r.right - r.left, r.bottom - r.top)));
                }
                el = match walker.GetParentElement(&el) {
                    Ok(p) => p,
                    Err(_) => return Ok(None),
                };
            }
            Ok(None)
        }
    }
}

#[cfg(windows)]
fn run(app: AppHandle, stop: mpsc::Receiver<()>) {
    use windows::Win32::System::Com::{
        CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
    };
    use windows::Win32::UI::Accessibility::{CUIAutomation, IUIAutomation};

    unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
    }
    let setup = || -> windows::core::Result<_> {
        let uia: IUIAutomation = unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)? };
        let walker = unsafe { uia.ControlViewWalker()? };
        Ok((uia, walker))
    };
    if let Ok((uia, walker)) = setup() {
        let mut last: Option<Target> = None;
        let mut first = true;
        loop {
            match stop.recv_timeout(PERIOD) {
                Ok(()) | Err(RecvTimeoutError::Disconnected) => break,
                Err(RecvTimeoutError::Timeout) => {}
            }
            let mut pt = windows_sys::Win32::Foundation::POINT { x: 0, y: 0 };
            if unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetCursorPos(&mut pt) } == 0 {
                continue;
            }
            let mons = crate::monitors::list();
            let Some(m) = mons
                .iter()
                .find(|m| pt.x >= m.x && pt.x < m.x + m.w && pt.y >= m.y && pt.y < m.y + m.h)
                .cloned()
            else {
                continue;
            };
            let r = radius(&m);
            let mut cands: Vec<Px> = Vec::with_capacity(5);
            for (x, y) in sample_points(pt.x, pt.y, r) {
                if let Ok(Some(c)) = uia::clickable_at(&uia, &walker, x, y) {
                    if !cands.contains(&c) {
                        cands.push(c);
                    }
                }
            }
            let target = pick(&cands, pt.x, pt.y, &m).map(|c| Target {
                rect: crate::keyboard::normalize(&mons, c),
                area: crate::keyboard::normalize(&mons, (c.0 - r, c.1 - r, c.2 + 2 * r, c.3 + 2 * r)),
            });
            if first || target != last {
                first = false;
                let _ = app.emit_to(crate::MAIN_WINDOW, "ui-magnet", target.clone());
                last = target;
            }
        }
    }
    let _ = app.emit_to(crate::MAIN_WINDOW, "ui-magnet", None::<Target>);
    unsafe { CoUninitialize() };
}

/// Prende o apaga el imán universal (solo corre con el control activo y la opción prendida).
pub fn set(on: bool, app: &AppHandle) {
    let mut w = WATCHER.lock().unwrap();
    if !on {
        if let Some(stop) = w.take() {
            let _ = stop.send(());
        }
        return;
    }
    if w.is_some() {
        return;
    }
    #[cfg(windows)]
    {
        let (tx, rx) = mpsc::channel::<()>();
        let app = app.clone();
        if std::thread::Builder::new().name("iman-universal".into()).spawn(move || run(app, rx)).is_ok() {
            *w = Some(tx);
        }
    }
    #[cfg(not(windows))]
    let _ = app;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mon() -> MonitorInfo {
        MonitorInfo { x: 0, y: 0, w: 1920, h: 1080, primary: true, name: String::new() }
    }

    #[test]
    fn elige_el_control_mas_cercano_dentro_del_radio() {
        let boton = (100, 100, 80, 30);
        let enlace = (300, 100, 60, 20);
        assert_eq!(pick(&[enlace, boton], 120, 110, &mon()), Some(boton));
        // a 15 px del borde del botón: todavía engancha
        assert_eq!(pick(&[boton], 195, 110, &mon()), Some(boton));
        // a 40 px: no
        assert_eq!(pick(&[boton], 220, 110, &mon()), None);
    }

    #[test]
    fn descarta_lo_muy_grande_o_minusculo() {
        let fila_enorme = (0, 100, 1900, 30);
        let panel = (0, 0, 300, 600);
        let fantasma = (100, 100, 0, 0);
        assert_eq!(pick(&[fila_enorme, panel, fantasma], 120, 110, &mon()), None);
    }

    #[test]
    fn los_puntos_rodean_al_cursor() {
        let r = radius(&mon());
        assert_eq!(r, 21);
        assert_eq!(sample_points(10, 10, r)[0], (10, 10));
    }
}
