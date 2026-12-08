//! Detecta cuándo el foco entra en un campo de texto, en cualquier app o en una página web, con
//! UI Automation (lo mismo que usan los lectores de pantalla y el teclado táctil de Windows).
//! Escucha el evento de cambio de foco: no consulta a cada rato.
//!
//! Privacidad: solo mira el tipo de elemento, si es editable y dónde está. Nunca lee el texto.

use std::sync::mpsc;
use std::sync::Mutex;

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use windows::core::{implement, Ref, Result};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement, IUIAutomationFocusChangedEventHandler,
    IUIAutomationFocusChangedEventHandler_Impl, IUIAutomationValuePattern, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
    UIA_ValuePatternId,
};

/// Rectángulo (px físicos: x, y, ancho, alto) del último campo de texto que tomó el foco.
static LAST_FIELD: Mutex<Option<(i32, i32, i32, i32)>> = Mutex::new(None);
/// Observador en marcha (al soltarlo se detiene).
static WATCHER: Mutex<Option<mpsc::Sender<()>>> = Mutex::new(None);

#[derive(Clone, Serialize)]
struct TextFocus {
    editable: bool,
}

pub fn last_field() -> Option<(i32, i32, i32, i32)> {
    *LAST_FIELD.lock().unwrap()
}

/// `None`: el foco está en GestoPuntero (no cuenta). `Some(editable)` para cualquier otra app.
fn classify(el: &IUIAutomationElement) -> Option<bool> {
    unsafe {
        if el.CurrentProcessId().ok() == Some(std::process::id() as i32) {
            return None;
        }
        let ct = el.CurrentControlType().ok()?;
        if ct != UIA_EditControlTypeId && ct != UIA_DocumentControlTypeId {
            return Some(false);
        }
        // una página web entera es un «Document» de solo lectura; un campo o un editor no
        if let Ok(v) = el.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) {
            return Some(!v.CurrentIsReadOnly().map(|b| b.as_bool()).unwrap_or(true));
        }
        Some(ct == UIA_EditControlTypeId)
    }
}

#[implement(IUIAutomationFocusChangedEventHandler)]
struct Handler {
    app: AppHandle,
}

impl IUIAutomationFocusChangedEventHandler_Impl for Handler_Impl {
    fn HandleFocusChangedEvent(&self, sender: Ref<IUIAutomationElement>) -> Result<()> {
        let Some(el) = sender.as_ref() else { return Ok(()) };
        let Some(editable) = classify(el) else { return Ok(()) };
        if editable {
            if let Ok(r) = unsafe { el.CurrentBoundingRectangle() } {
                *LAST_FIELD.lock().unwrap() = Some((r.left, r.top, r.right - r.left, r.bottom - r.top));
            }
        }
        let _ = self.app.emit_to(crate::MAIN_WINDOW, "text-focus", TextFocus { editable });
        Ok(())
    }
}

/// Prende o apaga el observador de foco (solo corre con el control activo y la opción prendida).
pub fn set(on: bool, app: &AppHandle) {
    let mut w = WATCHER.lock().unwrap();
    if !on {
        if let Some(stop) = w.take() {
            let _ = stop.send(());
        }
        *LAST_FIELD.lock().unwrap() = None;
        return;
    }
    if w.is_some() {
        return;
    }
    let (tx, rx) = mpsc::channel::<()>();
    let app = app.clone();
    let spawned = std::thread::Builder::new().name("foco-de-texto".into()).spawn(move || unsafe {
        if CoInitializeEx(None, COINIT_MULTITHREADED).is_err() {
            return;
        }
        let run = || -> Result<()> {
            let uia: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER)?;
            let handler: IUIAutomationFocusChangedEventHandler = Handler { app }.into();
            uia.AddFocusChangedEventHandler(None::<&IUIAutomationCacheRequest>, &handler)?;
            let _ = rx.recv();
            uia.RemoveFocusChangedEventHandler(&handler)?;
            Ok(())
        };
        let _ = run();
        CoUninitialize();
    });
    if spawned.is_ok() {
        *w = Some(tx);
    }
}
