//! Monitores conectados (en píxeles físicos del escritorio virtual) y aviso cuando cambian.

use serde::Serialize;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub x: i32,
    pub y: i32,
    pub w: i32,
    pub h: i32,
    pub primary: bool,
    pub name: String,
}

#[cfg(windows)]
pub fn list() -> Vec<MonitorInfo> {
    use windows_sys::core::BOOL;
    use windows_sys::Win32::Foundation::{LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{EnumDisplayMonitors, GetMonitorInfoW, HDC, HMONITOR, MONITORINFOEXW};

    const MONITORINFOF_PRIMARY: u32 = 1;

    unsafe extern "system" fn cb(hmon: HMONITOR, _hdc: HDC, _rect: *mut RECT, data: LPARAM) -> BOOL {
        let out = &mut *(data as *mut Vec<MonitorInfo>);
        let mut info: MONITORINFOEXW = std::mem::zeroed();
        info.monitorInfo.cbSize = std::mem::size_of::<MONITORINFOEXW>() as u32;
        if GetMonitorInfoW(hmon, &mut info as *mut MONITORINFOEXW as *mut _) != 0 {
            let r = info.monitorInfo.rcMonitor;
            let end = info.szDevice.iter().position(|&c| c == 0).unwrap_or(info.szDevice.len());
            out.push(MonitorInfo {
                x: r.left,
                y: r.top,
                w: r.right - r.left,
                h: r.bottom - r.top,
                primary: info.monitorInfo.dwFlags & MONITORINFOF_PRIMARY != 0,
                name: String::from_utf16_lossy(&info.szDevice[..end]).trim_start_matches("\\\\.\\").to_string(),
            });
        }
        1
    }

    let mut out: Vec<MonitorInfo> = Vec::new();
    unsafe {
        EnumDisplayMonitors(std::ptr::null_mut(), std::ptr::null(), Some(cb), &mut out as *mut _ as LPARAM);
    }
    if out.is_empty() {
        out.push(MonitorInfo { x: 0, y: 0, w: 1920, h: 1080, primary: true, name: "DISPLAY1".into() });
    }
    out
}

#[cfg(not(windows))]
pub fn list() -> Vec<MonitorInfo> {
    vec![MonitorInfo { x: 0, y: 0, w: 1920, h: 1080, primary: true, name: "DISPLAY1".into() }]
}

/// Revisa cada 2 s si cambió la disposición de monitores y avisa.
pub fn watch<F: Fn(Vec<MonitorInfo>) + Send + 'static>(on_change: F) {
    std::thread::Builder::new()
        .name("monitors".into())
        .spawn(move || {
            let mut last = list();
            loop {
                std::thread::sleep(std::time::Duration::from_secs(2));
                let now = list();
                if now != last {
                    last = now.clone();
                    on_change(now);
                }
            }
        })
        .ok();
}
