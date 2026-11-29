//! Gesto de marco → pantalla completa del video del monitor principal.
//!
//! Busca, de arriba hacia abajo en el orden de las ventanas, la primera ventana visible del
//! monitor principal (prefiriendo navegadores y reproductores), la trae al frente y le envía
//! la tecla de pantalla completa que usa esa aplicación: «F» en YouTube, Netflix, Twitch, VLC
//! o mpv; Alt+Enter en MPC y el Reproductor de Windows Media; F11 en el resto. Repetir el
//! gesto vuelve a la vista normal.

use std::mem::size_of;

use windows_sys::Win32::Foundation::{CloseHandle, HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows_sys::Win32::Graphics::Gdi::{MonitorFromPoint, MonitorFromWindow, MONITOR_DEFAULTTONEAREST, MONITOR_DEFAULTTOPRIMARY};
use windows_sys::Win32::System::Threading::{
    AttachThreadInput, GetCurrentProcessId, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW,
    PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP, MAPVK_VK_TO_VSC, VK_F11,
    VK_MENU, VK_RETURN,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    BringWindowToTop, GetClassNameW, GetForegroundWindow, GetGUIThreadInfo, GetTopWindow, GetWindow, GetWindowLongW,
    GetWindowRect, GUITHREADINFO, GUI_CARETBLINKING,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsIconic, IsWindowVisible, SetForegroundWindow,
    GWL_EXSTYLE, GW_HWNDNEXT, WS_EX_TOOLWINDOW,
};

const BROWSERS: &[&str] = &[
    "chrome.exe", "msedge.exe", "firefox.exe", "brave.exe", "opera.exe", "opera_gx.exe", "vivaldi.exe", "arc.exe",
    "zen.exe", "librewolf.exe",
];
const KEY_F_PLAYERS: &[&str] = &["vlc.exe", "mpv.exe", "stremio.exe", "plex.exe", "plexhtpc.exe"];
const ALT_ENTER_PLAYERS: &[&str] = &["mpc-hc64.exe", "mpc-hc.exe", "mpc-be64.exe", "mpc-be.exe", "wmplayer.exe"];
const ENTER_PLAYERS: &[&str] = &["potplayermini64.exe", "potplayermini.exe"];
const SKIP_CLASSES: &[&str] = &[
    "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "Progman", "WorkerW", "NotifyIconOverflowWindow",
    "Windows.UI.Core.CoreWindow", "TopLevelWindowForOverflowXamlIsland", "XamlExplorerHostIslandWindow",
];

#[derive(Clone, Copy)]
enum Key {
    F,
    F11,
    AltEnter,
    Enter,
}

struct Candidate {
    hwnd: HWND,
    exe: String,
    title: String,
}

fn wide_to_string(buf: &[u16]) -> String {
    let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
    String::from_utf16_lossy(&buf[..end])
}

unsafe fn process_exe(pid: u32) -> String {
    let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if h.is_null() {
        return String::new();
    }
    let mut buf = [0u16; 520];
    let mut len = buf.len() as u32;
    let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
    CloseHandle(h);
    if ok == 0 {
        return String::new();
    }
    let path = wide_to_string(&buf[..len as usize]);
    path.rsplit('\\').next().unwrap_or("").to_ascii_lowercase()
}

unsafe fn eligible(hwnd: HWND, own_pid: u32, primary: *mut core::ffi::c_void) -> Option<Candidate> {
    if IsWindowVisible(hwnd) == 0 || IsIconic(hwnd) != 0 {
        return None;
    }
    if (GetWindowLongW(hwnd, GWL_EXSTYLE) as u32) & WS_EX_TOOLWINDOW != 0 {
        return None;
    }
    let mut cloaked: u32 = 0;
    DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED as u32, &mut cloaked as *mut u32 as *mut _, size_of::<u32>() as u32);
    if cloaked != 0 {
        return None;
    }
    if GetWindowTextLengthW(hwnd) == 0 {
        return None;
    }
    let mut class = [0u16; 128];
    GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
    let class = wide_to_string(&class);
    if SKIP_CLASSES.contains(&class.as_str()) {
        return None;
    }
    let mut pid = 0u32;
    GetWindowThreadProcessId(hwnd, &mut pid);
    if pid == own_pid {
        return None;
    }
    if MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST) != primary {
        return None;
    }
    let mut r: RECT = std::mem::zeroed();
    GetWindowRect(hwnd, &mut r);
    if (r.right - r.left) < 200 || (r.bottom - r.top) < 150 {
        return None;
    }
    let mut title = [0u16; 256];
    GetWindowTextW(hwnd, title.as_mut_ptr(), title.len() as i32);
    Some(Candidate { hwnd, exe: process_exe(pid), title: wide_to_string(&title) })
}

fn key_for(exe: &str) -> Key {
    if BROWSERS.contains(&exe) || KEY_F_PLAYERS.contains(&exe) {
        Key::F
    } else if ALT_ENTER_PLAYERS.contains(&exe) {
        Key::AltEnter
    } else if ENTER_PLAYERS.contains(&exe) {
        Key::Enter
    } else {
        Key::F11
    }
}

fn is_media_app(exe: &str) -> bool {
    BROWSERS.contains(&exe)
        || KEY_F_PLAYERS.contains(&exe)
        || ALT_ENTER_PLAYERS.contains(&exe)
        || ENTER_PLAYERS.contains(&exe)
        || exe.contains("media.player")
        || exe.contains("video")
        || exe == "applicationframehost.exe"
}

fn key_input(vk: u16, up: bool) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT {
                wVk: vk,
                wScan: unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC) } as u16,
                dwFlags: if up { KEYEVENTF_KEYUP } else { 0 },
                time: 0,
                dwExtraInfo: 0,
            },
        },
    }
}

fn send_key(key: Key) -> bool {
    const VK_F: u16 = 0x46;
    let seq: Vec<INPUT> = match key {
        Key::F => vec![key_input(VK_F, false), key_input(VK_F, true)],
        Key::F11 => vec![key_input(VK_F11, false), key_input(VK_F11, true)],
        Key::Enter => vec![key_input(VK_RETURN, false), key_input(VK_RETURN, true)],
        Key::AltEnter => vec![
            key_input(VK_MENU, false),
            key_input(VK_RETURN, false),
            key_input(VK_RETURN, true),
            key_input(VK_MENU, true),
        ],
    };
    let sent = unsafe { SendInput(seq.len() as u32, seq.as_ptr(), size_of::<INPUT>() as i32) };
    sent as usize == seq.len()
}

/// Trae la ventana al frente aunque otra app tenga el foco (Windows lo restringe a procesos
/// en segundo plano; enganchar temporalmente la cola de entrada del hilo en foco lo permite).
unsafe fn focus(hwnd: HWND) {
    let fg = GetForegroundWindow();
    if fg == hwnd {
        return;
    }
    let fg_thread = GetWindowThreadProcessId(fg, std::ptr::null_mut());
    let me = GetCurrentThreadId();
    let attached = fg_thread != 0 && fg_thread != me && AttachThreadInput(me, fg_thread, 1) != 0;
    BringWindowToTop(hwnd);
    SetForegroundWindow(hwnd);
    if attached {
        AttachThreadInput(me, fg_thread, 0);
    }
}

/// ¿La ventana tiene un cursor de texto activo (foco en un campo de texto)?
/// Es una pista: los navegadores no siempre crean el cursor de texto del sistema.
unsafe fn text_caret(hwnd: HWND) -> bool {
    let thread = GetWindowThreadProcessId(hwnd, std::ptr::null_mut());
    let mut info: GUITHREADINFO = std::mem::zeroed();
    info.cbSize = size_of::<GUITHREADINFO>() as u32;
    if GetGUIThreadInfo(thread, &mut info) == 0 {
        return false;
    }
    !info.hwndCaret.is_null() || info.flags & GUI_CARETBLINKING != 0
}

/// Alterna la pantalla completa. Devuelve el título de la ventana afectada.
pub fn toggle_fullscreen() -> Result<String, String> {
    unsafe {
        let primary = MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY);
        let own = GetCurrentProcessId();
        let mut first: Option<Candidate> = None;
        let mut media: Option<Candidate> = None;
        let mut h = GetTopWindow(std::ptr::null_mut());
        let mut guard = 0;
        while !h.is_null() && guard < 4000 {
            guard += 1;
            if let Some(c) = eligible(h, own, primary) {
                if is_media_app(&c.exe) {
                    media = Some(c);
                    break;
                }
                if first.is_none() {
                    first = Some(c);
                }
            }
            h = GetWindow(h, GW_HWNDNEXT);
        }
        let target = media.or(first).ok_or("No encontré ninguna ventana en el monitor principal.")?;
        focus(target.hwnd);
        std::thread::sleep(std::time::Duration::from_millis(80));
        if GetForegroundWindow() != target.hwnd {
            return Err(format!("Windows no dejó traer al frente «{}».", target.title));
        }
        let key = key_for(&target.exe);
        if matches!(key, Key::F) && BROWSERS.contains(&target.exe.as_str()) && text_caret(target.hwnd) {
            // La «F» se escribiría en el buscador o en la barra de direcciones.
            return Err("El foco está en un campo de texto: tocá el video y repetí el marco.".into());
        }
        if !send_key(key) {
            return Err("No se pudo enviar la tecla de pantalla completa.".into());
        }
        Ok(target.title)
    }
}
