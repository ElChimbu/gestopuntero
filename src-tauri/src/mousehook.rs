//! Detecta el uso del mouse o touchpad físico con un hook de bajo nivel. Solo registra la hora
//! (y la posición, para ignorar temblores de unos pocos píxeles):
//! los eventos con la marca LLMHF_INJECTED (los de SendInput, incluidos los nuestros) se ignoran.

use std::sync::{Arc, OnceLock};

use input_exec::PhysicalActivity;
use windows_sys::Win32::Foundation::{LPARAM, LRESULT, POINT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetCursorPos, GetMessageW, SetWindowsHookExW, LLMHF_INJECTED, MSG, MSLLHOOKSTRUCT, WH_MOUSE_LL, WM_MOUSEMOVE,
};

static ACTIVITY: OnceLock<Arc<PhysicalActivity>> = OnceLock::new();

unsafe extern "system" fn hook(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code >= 0 && lparam != 0 {
        let info = &*(lparam as *const MSLLHOOKSTRUCT);
        if info.flags & LLMHF_INJECTED == 0 {
            if let Some(a) = ACTIVITY.get() {
                if wparam as u32 == WM_MOUSEMOVE {
                    // Desplazamiento físico = destino del evento − posición actual (antes de
                    // aplicarlo). Un temblor del sensor o de la mesa no cuenta.
                    let mut cur = POINT { x: 0, y: 0 };
                    if GetCursorPos(&mut cur) != 0 {
                        a.moved(info.pt.x - cur.x, info.pt.y - cur.y);
                    } else {
                        a.clicked();
                    }
                } else {
                    a.clicked(); // botones y rueda
                }
            }
        }
    }
    CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam)
}

/// Instala el hook en un hilo propio con su bucle de mensajes.
pub fn start(activity: Arc<PhysicalActivity>) {
    if ACTIVITY.set(activity).is_err() {
        return;
    }
    std::thread::Builder::new()
        .name("mouse-hook".into())
        .spawn(|| unsafe {
            let h = SetWindowsHookExW(WH_MOUSE_LL, Some(hook), GetModuleHandleW(std::ptr::null()), 0);
            if h.is_null() {
                return;
            }
            let mut msg: MSG = std::mem::zeroed();
            while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {}
        })
        .ok();
}
