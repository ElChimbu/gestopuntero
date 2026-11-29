//! App al frente (para los perfiles por aplicación). Se consulta cada 0,4 s, que es barato
//! (GetForegroundWindow + nombre del proceso solo cuando cambia la ventana), y se avisa al cambiar.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ForegroundApp {
    /// nombre del ejecutable sin «.exe», en minúsculas («chrome», «excel», «steam»…)
    pub exe: String,
    /// título de la ventana (para mostrar)
    pub title: String,
    /// es la ventana de GestoPuntero
    pub own: bool,
}

#[cfg(windows)]
pub fn process_name(pid: u32) -> Option<String> {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid == 0 {
        return None;
    }
    unsafe {
        let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if h.is_null() {
            return None;
        }
        let mut buf = [0u16; 520];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(h, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
        CloseHandle(h);
        if ok == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        let file = path.rsplit('\\').next().unwrap_or(&path);
        let lower = file.to_ascii_lowercase();
        Some(lower.strip_suffix(".exe").unwrap_or(&lower).to_string())
    }
}

#[cfg(windows)]
pub fn current() -> Option<ForegroundApp> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowTextW, GetWindowThreadProcessId};
    unsafe {
        let hwnd = GetForegroundWindow();
        if hwnd.is_null() {
            return None;
        }
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        let exe = process_name(pid)?;
        let mut buf = [0u16; 256];
        let n = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32).max(0) as usize;
        Some(ForegroundApp { exe, title: String::from_utf16_lossy(&buf[..n]), own: pid == std::process::id() })
    }
}

#[cfg(not(windows))]
pub fn current() -> Option<ForegroundApp> {
    None
}

/// Avisa cada vez que cambia la app al frente (no cuando solo cambia el título).
pub fn watch<F: Fn(ForegroundApp) + Send + 'static>(on_change: F) {
    std::thread::Builder::new()
        .name("foreground".into())
        .spawn(move || {
            let mut last: Option<(String, bool)> = None;
            loop {
                if let Some(app) = current() {
                    let key = (app.exe.clone(), app.own);
                    if last.as_ref() != Some(&key) {
                        last = Some(key);
                        on_change(app);
                    }
                }
                std::thread::sleep(std::time::Duration::from_millis(400));
            }
        })
        .expect("hilo de app al frente");
}
