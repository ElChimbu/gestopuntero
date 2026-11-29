//! Sesiones de audio de Windows (lo que muestra el Mezclador de volumen). Sirve para silenciar
//! las apps que siguen sonando después de pausar los controles multimedia: juegos, reproductores
//! viejos, llamadas, páginas que no se registran… y para volver a activarlas.
//!
//! Lo que silenciamos se anota en un archivo: si la app se cierra de golpe, al volver a abrirla
//! se les devuelve el sonido.

use std::collections::HashSet;
use std::path::PathBuf;
use std::time::Duration;

use windows::core::{Interface, PWSTR};
use windows::Win32::Media::Audio::Endpoints::IAudioMeterInformation;
use windows::Win32::Media::Audio::{
    eRender, AudioSessionStateActive, IAudioSessionControl, IAudioSessionControl2, IAudioSessionManager2,
    IMMDeviceEnumerator, ISimpleAudioVolume, MMDeviceEnumerator, DEVICE_STATE_ACTIVE,
};
use windows::Win32::Foundation::S_OK;
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CLSCTX_ALL, COINIT_MULTITHREADED};

/// Pico por encima del cual una sesión «está sonando» (0..1).
const SOUND_PEAK: f32 = 0.01;

struct SessionInfo {
    /// identificador estable de la sesión (app + dispositivo); sirve entre ejecuciones
    id: String,
    pid: u32,
    control: IAudioSessionControl,
}

pub struct AudioSessions {
    com_ready: bool,
    /// sesiones que silenciamos nosotros
    muted: HashSet<String>,
    store: Option<PathBuf>,
    own_pid: u32,
}

/// Una app silenciada, con nombre para mostrar.
pub struct Muted {
    pub name: String,
}

impl AudioSessions {
    /// `store`: archivo donde anotar lo silenciado (para restaurarlo tras un cierre brusco).
    pub fn new(store: Option<PathBuf>) -> Self {
        Self { com_ready: false, muted: HashSet::new(), store, own_pid: std::process::id() }
    }

    fn ensure_com(&mut self) {
        if !self.com_ready {
            // S_FALSE (ya inicializado) o RPC_E_CHANGED_MODE (otro modo) también sirven.
            unsafe {
                let _ = CoInitializeEx(None, COINIT_MULTITHREADED);
            }
            self.com_ready = true;
        }
    }

    fn sessions(&mut self) -> windows::core::Result<Vec<SessionInfo>> {
        self.ensure_com();
        let mut out = Vec::new();
        unsafe {
            let en: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL)?;
            // Todas las salidas activas (parlantes, auriculares, HDMI…), no solo la predeterminada.
            let devices = en.EnumAudioEndpoints(eRender, DEVICE_STATE_ACTIVE)?;
            for d in 0..devices.GetCount()? {
                let Ok(device) = devices.Item(d) else { continue };
                let Ok(mgr) = device.Activate::<IAudioSessionManager2>(CLSCTX_ALL, None) else { continue };
                let Ok(list) = mgr.GetSessionEnumerator() else { continue };
                for i in 0..list.GetCount().unwrap_or(0) {
                    let Ok(control) = list.GetSession(i) else { continue };
                    let Ok(c2) = control.cast::<IAudioSessionControl2>() else { continue };
                    if c2.IsSystemSoundsSession() == S_OK {
                        continue; // sonidos de Windows
                    }
                    let pid = c2.GetProcessId().unwrap_or(0);
                    let id = c2.GetSessionIdentifier().map(|p| take_pwstr(p)).unwrap_or_default();
                    if id.is_empty() || pid == self.own_pid {
                        continue;
                    }
                    out.push(SessionInfo { id, pid, control });
                }
            }
        }
        Ok(out)
    }

    /// Sesiones que suenan ahora (sin contar las que silenciamos ni las ya silenciadas por el usuario).
    /// Mide el pico varias veces durante `window` para no perder audio con pausas cortas.
    fn sounding(&mut self, window: Duration) -> windows::core::Result<Vec<SessionInfo>> {
        let all = self.sessions()?;
        let mut peaks = vec![0f32; all.len()];
        let steps = 4;
        for step in 0..steps {
            for (i, s) in all.iter().enumerate() {
                unsafe {
                    if s.control.GetState().ok() != Some(AudioSessionStateActive) {
                        continue;
                    }
                    if let Ok(m) = s.control.cast::<IAudioMeterInformation>() {
                        peaks[i] = peaks[i].max(m.GetPeakValue().unwrap_or(0.0));
                    }
                }
            }
            if step + 1 < steps {
                std::thread::sleep(window / steps);
            }
        }
        Ok(all
            .into_iter()
            .zip(peaks)
            .filter(|(s, p)| {
                *p > SOUND_PEAK
                    && !self.muted.contains(&s.id)
                    && unsafe { s.control.cast::<ISimpleAudioVolume>().and_then(|v| v.GetMute()) }
                        .map(|m| !m.as_bool())
                        .unwrap_or(false)
            })
            .map(|(s, _)| s)
            .collect())
    }

    /// ¿Suena algo que no hayamos silenciado nosotros?
    pub fn anything_sounding(&mut self) -> bool {
        self.sounding(Duration::from_millis(150)).map(|v| !v.is_empty()).unwrap_or(false)
    }

    /// Silencia lo que siga sonando. Devuelve las apps silenciadas.
    pub fn mute_sounding(&mut self) -> Vec<Muted> {
        let Ok(list) = self.sounding(Duration::from_millis(300)) else { return Vec::new() };
        let mut out = Vec::new();
        for s in list {
            let ok = unsafe { s.control.cast::<ISimpleAudioVolume>().and_then(|v| v.SetMute(true, std::ptr::null())) }.is_ok();
            if ok {
                self.muted.insert(s.id.clone());
                out.push(Muted { name: process_name(s.pid).unwrap_or_else(|| "una app".into()) });
            }
        }
        self.save();
        out
    }

    /// Devuelve el sonido a lo que silenciamos. Devuelve cuántas sesiones se restauraron.
    pub fn unmute_ours(&mut self) -> Vec<Muted> {
        if self.muted.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        if let Ok(list) = self.sessions() {
            for s in list.iter().filter(|s| self.muted.contains(&s.id)) {
                let ok = unsafe { s.control.cast::<ISimpleAudioVolume>().and_then(|v| v.SetMute(false, std::ptr::null())) }.is_ok();
                if ok {
                    out.push(Muted { name: process_name(s.pid).unwrap_or_else(|| "una app".into()) });
                }
            }
        }
        // Lo que ya no existe (app cerrada) no hace falta restaurarlo.
        self.muted.clear();
        self.save();
        out
    }

    pub fn has_muted(&self) -> bool {
        !self.muted.is_empty()
    }

    /// Al iniciar: si quedaron apps silenciadas de una ejecución anterior, se restauran.
    pub fn restore_after_crash(&mut self) -> usize {
        let Some(path) = &self.store else { return 0 };
        let Ok(text) = std::fs::read_to_string(path) else { return 0 };
        self.muted = text.lines().filter(|l| !l.trim().is_empty()).map(str::to_string).collect();
        self.unmute_ours().len()
    }

    fn save(&self) {
        let Some(path) = &self.store else { return };
        if self.muted.is_empty() {
            let _ = std::fs::remove_file(path);
        } else {
            let text: Vec<&str> = self.muted.iter().map(String::as_str).collect();
            let _ = std::fs::write(path, text.join("\n"));
        }
    }
}

unsafe fn take_pwstr(p: PWSTR) -> String {
    if p.is_null() {
        return String::new();
    }
    let s = p.to_string().unwrap_or_default();
    CoTaskMemFree(Some(p.0 as *const _));
    s
}

fn process_name(pid: u32) -> Option<String> {
    crate::foreground::process_name(pid)
}
