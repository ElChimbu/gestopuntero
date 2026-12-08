//! Volumen general de Windows (el de la bandeja) con Core Audio, para la perilla de volumen.
//!
//! Se cambia la salida predeterminada (parlantes o auriculares activos). Los pasos son
//! relativos al nivel actual: si el usuario lo cambió con el teclado o la bandeja, la perilla
//! sigue desde ahí.

use windows::Win32::Media::Audio::Endpoints::IAudioEndpointVolume;
use windows::Win32::Media::Audio::{eConsole, eRender, IMMDeviceEnumerator, MMDeviceEnumerator};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_ALL, COINIT_MULTITHREADED};

/// Cuánto cambia cada paso de la perilla.
pub const STEP: f32 = 0.02;

pub struct VolumeLevel {
    /// 0..100
    pub percent: u32,
    pub muted: bool,
}

/// Aplica `steps` pasos (positivo sube) y devuelve el nivel resultante.
pub fn change(steps: i32) -> Result<VolumeLevel, String> {
    unsafe {
        // S_FALSE (ya inicializado) o RPC_E_CHANGED_MODE (otro modo) también sirven.
        let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
        let en: IMMDeviceEnumerator =
            CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(|e| format!("audio: {e}"))?;
        let device = en
            .GetDefaultAudioEndpoint(eRender, eConsole)
            .map_err(|_| "No hay una salida de audio activa".to_string())?;
        let vol = device
            .Activate::<IAudioEndpointVolume>(CLSCTX_ALL, None)
            .map_err(|e| format!("audio: {e}"))?;
        let cur = vol.GetMasterVolumeLevelScalar().map_err(|e| format!("audio: {e}"))?;
        // redondeado a la grilla de 2 %, así subir y bajar vuelve siempre al mismo lugar
        let next = (((cur / STEP).round() + steps as f32) * STEP).clamp(0.0, 1.0);
        vol.SetMasterVolumeLevelScalar(next, std::ptr::null()).map_err(|e| format!("audio: {e}"))?;
        // subir el volumen con el sonido silenciado no se oiría: se quita el silencio
        let mut muted = vol.GetMute().map(|b| b.as_bool()).unwrap_or(false);
        if muted && steps > 0 && vol.SetMute(false, std::ptr::null()).is_ok() {
            muted = false;
        }
        Ok(VolumeLevel { percent: (next * 100.0).round() as u32, muted })
    }
}
