//! Atajo global para pausar/reanudar, registrado con `RegisterHotKey` (Win32).
//!
//! `RegisterHotKey` exige que el registro y el bucle de mensajes vivan en el mismo hilo,
//! así que el servicio tiene un hilo propio; los cambios de atajo se le piden con
//! `PostThreadMessageW` y el resultado vuelve por un canal.

use serde::Serialize;

#[derive(Debug, Clone, Copy)]
pub struct HotkeyPreset {
    pub id: &'static str,
    pub label: &'static str,
    pub modifiers: u32,
    pub vk: u32,
}

// Modificadores de RegisterHotKey (MOD_ALT=1, MOD_CONTROL=2, MOD_SHIFT=4, MOD_WIN=8)
const ALT: u32 = 0x1;
const CTRL: u32 = 0x2;
const SHIFT: u32 = 0x4;

/// Atajos ofrecidos en la interfaz. Se evitan combinaciones Ctrl+Alt con letras que AltGr
/// usa en teclados en español (Q, E, 2, …).
pub const PRESETS: &[HotkeyPreset] = &[
    HotkeyPreset { id: "ctrl_alt_g", label: "Ctrl + Alt + G", modifiers: CTRL | ALT, vk: 0x47 },
    HotkeyPreset { id: "ctrl_shift_g", label: "Ctrl + Shift + G", modifiers: CTRL | SHIFT, vk: 0x47 },
    HotkeyPreset { id: "ctrl_alt_m", label: "Ctrl + Alt + M", modifiers: CTRL | ALT, vk: 0x4D },
    HotkeyPreset { id: "ctrl_shift_f9", label: "Ctrl + Shift + F9", modifiers: CTRL | SHIFT, vk: 0x78 },
    HotkeyPreset { id: "pause", label: "Pausa (tecla Pausa/Inter)", modifiers: 0, vk: 0x13 },
];

pub const DEFAULT_PRESET: &str = "ctrl_alt_g";

pub fn preset(id: &str) -> Option<&'static HotkeyPreset> {
    PRESETS.iter().find(|p| p.id == id)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyStatus {
    pub id: String,
    pub label: String,
    pub registered: bool,
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyOption {
    pub id: &'static str,
    pub label: &'static str,
}

pub fn options() -> Vec<HotkeyOption> {
    PRESETS.iter().map(|p| HotkeyOption { id: p.id, label: p.label }).collect()
}

#[cfg(windows)]
mod imp {
    use super::*;
    use std::sync::mpsc::{self, Receiver, Sender};
    use std::sync::Mutex;
    use std::time::Duration;
    use windows_sys::Win32::Foundation::GetLastError;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        RegisterHotKey, UnregisterHotKey, MOD_NOREPEAT,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        GetMessageW, PeekMessageW, PostThreadMessageW, MSG, PM_NOREMOVE, WM_APP, WM_HOTKEY,
    };

    const HOTKEY_ID: i32 = 0x4750; // "GP"
    const WM_SET_HOTKEY: u32 = WM_APP + 1;
    const WM_STOP: u32 = WM_APP + 2;
    const ERROR_HOTKEY_ALREADY_REGISTERED: u32 = 1409;

    pub struct HotkeyService {
        thread_id: u32,
        results: Mutex<Receiver<Result<(), String>>>,
    }

    fn register(p: &HotkeyPreset) -> Result<(), String> {
        let ok = unsafe { RegisterHotKey(std::ptr::null_mut(), HOTKEY_ID, p.modifiers | MOD_NOREPEAT, p.vk) };
        if ok != 0 {
            return Ok(());
        }
        let code = unsafe { GetLastError() };
        Err(if code == ERROR_HOTKEY_ALREADY_REGISTERED {
            format!("Windows no permitió registrar {}: otra aplicación ya usa ese atajo.", p.label)
        } else {
            format!("Windows no permitió registrar {} (error {code}).", p.label)
        })
    }

    impl HotkeyService {
        /// Inicia el hilo y registra el atajo inicial. `on_press` se llama en el hilo del atajo.
        pub fn start<F>(initial: &'static HotkeyPreset, on_press: F) -> (Self, Result<(), String>)
        where
            F: Fn() + Send + 'static,
        {
            let (tid_tx, tid_rx) = mpsc::channel::<u32>();
            let (res_tx, res_rx): (Sender<Result<(), String>>, _) = mpsc::channel();
            std::thread::Builder::new()
                .name("hotkey".into())
                .spawn(move || unsafe {
                    let mut msg: MSG = std::mem::zeroed();
                    // Crea la cola de mensajes del hilo antes de anunciar su id.
                    PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
                    let _ = tid_tx.send(GetCurrentThreadId());
                    let _ = res_tx.send(register(initial));
                    loop {
                        let r = GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0);
                        if r <= 0 {
                            break;
                        }
                        match msg.message {
                            WM_HOTKEY if msg.wParam as i32 == HOTKEY_ID => on_press(),
                            WM_SET_HOTKEY => {
                                UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                                let p = &PRESETS[msg.wParam.min(PRESETS.len() - 1)];
                                let _ = res_tx.send(register(p));
                            }
                            WM_STOP => {
                                UnregisterHotKey(std::ptr::null_mut(), HOTKEY_ID);
                                break;
                            }
                            _ => {}
                        }
                    }
                })
                .expect("no se pudo crear el hilo del atajo");
            let thread_id = tid_rx.recv().unwrap_or(0);
            let first = res_rx
                .recv_timeout(Duration::from_secs(2))
                .unwrap_or_else(|_| Err("El servicio de atajos no respondió.".into()));
            (Self { thread_id, results: Mutex::new(res_rx) }, first)
        }

        pub fn change(&self, p: &'static HotkeyPreset) -> Result<(), String> {
            let index = PRESETS.iter().position(|x| x.id == p.id).unwrap_or(0);
            let rx = self.results.lock().map_err(|_| "estado del atajo inválido".to_string())?;
            let posted = unsafe { PostThreadMessageW(self.thread_id, WM_SET_HOTKEY, index, 0) };
            if posted == 0 {
                return Err("No se pudo comunicar con el servicio de atajos.".into());
            }
            rx.recv_timeout(Duration::from_secs(2))
                .unwrap_or_else(|_| Err("El servicio de atajos no respondió.".into()))
        }

        pub fn stop(&self) {
            unsafe {
                PostThreadMessageW(self.thread_id, WM_STOP, 0, 0);
            }
        }
    }
}

#[cfg(not(windows))]
mod imp {
    use super::*;

    /// En otras plataformas (desarrollo) no hay atajo global.
    pub struct HotkeyService;

    impl HotkeyService {
        pub fn start<F>(_initial: &'static HotkeyPreset, _on_press: F) -> (Self, Result<(), String>)
        where
            F: Fn() + Send + 'static,
        {
            (Self, Err("El atajo global solo está disponible en Windows.".into()))
        }
        pub fn change(&self, _p: &'static HotkeyPreset) -> Result<(), String> {
            Err("El atajo global solo está disponible en Windows.".into())
        }
        pub fn stop(&self) {}
    }
}

pub use imp::HotkeyService;
