//! Ajustes específicos de Windows.

use windows_sys::Win32::System::Threading::{
    GetCurrentProcess, ProcessPowerThrottling, SetProcessInformation,
    PROCESS_POWER_THROTTLING_CURRENT_VERSION, PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
    PROCESS_POWER_THROTTLING_STATE,
};

/// Excluye una ventana de las capturas de pantalla, grabaciones y pantallas compartidas (Teams,
/// Zoom, OBS): se sigue viendo en el monitor. Windows 10 2004 o posterior; antes no hace nada.
pub fn exclude_from_capture(hwnd: *mut core::ffi::c_void, on: bool) -> bool {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowDisplayAffinity, WDA_EXCLUDEFROMCAPTURE, WDA_NONE};
    unsafe { SetWindowDisplayAffinity(hwnd, if on { WDA_EXCLUDEFROMCAPTURE } else { WDA_NONE }) != 0 }
}

/// Excluye este proceso del modo "eficiencia" (EcoQoS) de Windows 11, que puede bajar la
/// frecuencia de los hilos cuando la ventana está oculta. El hilo que inyecta el mouse vive aquí.
pub fn disable_power_throttling() {
    let state = PROCESS_POWER_THROTTLING_STATE {
        Version: PROCESS_POWER_THROTTLING_CURRENT_VERSION,
        ControlMask: PROCESS_POWER_THROTTLING_EXECUTION_SPEED,
        StateMask: 0,
    };
    unsafe {
        SetProcessInformation(
            GetCurrentProcess(),
            ProcessPowerThrottling,
            &state as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<PROCESS_POWER_THROTTLING_STATE>() as u32,
        );
    }
}
