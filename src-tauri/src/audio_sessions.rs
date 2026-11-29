//! Sesiones de audio de Windows (lo que muestra el Mezclador de volumen). Sirve para silenciar
//! las apps que siguen sonando después de pausar los controles multimedia: juegos, reproductores
//! viejos, llamadas, páginas que no se registran… y para volver a activarlas.
//!
//! Lo que silenciamos se anota en un archivo: si la app se cierra de golpe, al volver a abrirla
//! se les devuelve el sonido.
//!
//! Identidad: en memoria se usa el identificador de INSTANCIA (`GetSessionInstanceIdentifier`),
//! único por sesión; el de sesión (`GetSessionIdentifier`) es el mismo para todas las sesiones de
//! una app en un dispositivo y des-silenciaría también las que el usuario silenció a mano. En
//! disco se guardan los dos: si la app silenciada sigue abierta, la instancia coincide; si se
//! reinició (instancia nueva, y Windows puede recordar el silencio por app), se recurre al
//! estable, pero solo al restaurar tras un cierre brusco.

use std::collections::{HashMap, HashSet};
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
    /// identificador de instancia: único por sesión
    id: String,
    /// identificador estable (app + dispositivo): se repite entre sesiones y ejecuciones
    stable: String,
    pid: u32,
    control: IAudioSessionControl,
}

pub struct AudioSessions {
    com_ready: bool,
    /// sesiones que silenciamos nosotros: instancia → identificador estable
    muted: HashMap<String, String>,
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
        Self { com_ready: false, muted: HashMap::new(), store, own_pid: std::process::id() }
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
                    let id = c2.GetSessionInstanceIdentifier().map(|p| take_pwstr(p)).unwrap_or_default();
                    let stable = c2.GetSessionIdentifier().map(|p| take_pwstr(p)).unwrap_or_default();
                    if id.is_empty() || pid == self.own_pid {
                        continue;
                    }
                    out.push(SessionInfo { id, stable, pid, control });
                }
            }
        }
        Ok(out)
    }

    /// Sesiones que suenan ahora (sin contar las que silenciamos ni las ya silenciadas por el usuario).
    /// Mide el pico varias veces durante `window` para no perder audio con pausas cortas.
    ///
    /// `Measure::FromNow` mide desde el primer instante. `Measure::AfterPause` duerme antes de cada
    /// medición: lo recién pausado todavía suena unos milisegundos (el búfer de audio de Chrome,
    /// por ejemplo) y no hay que silenciarlo; solo cuenta lo que sigue sonando después.
    fn sounding(&mut self, window: Duration, mode: Measure) -> windows::core::Result<Vec<SessionInfo>> {
        let all = self.sessions()?;
        let mut peaks = vec![0f32; all.len()];
        let steps: u32 = match mode {
            Measure::FromNow => 4,
            // con 300 ms: mediciones a los 100, 200 y 300 ms
            Measure::AfterPause => 3,
        };
        for step in 0..steps {
            if step > 0 || mode == Measure::AfterPause {
                std::thread::sleep(window / steps);
            }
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
        }
        Ok(all
            .into_iter()
            .zip(peaks)
            .filter(|(s, p)| {
                *p > SOUND_PEAK
                    && !self.muted.contains_key(&s.id)
                    && unsafe { s.control.cast::<ISimpleAudioVolume>().and_then(|v| v.GetMute()) }
                        .map(|m| !m.as_bool())
                        .unwrap_or(false)
            })
            .map(|(s, _)| s)
            .collect())
    }

    /// ¿Suena algo que no hayamos silenciado nosotros? Es la pregunta previa a decidir (no hubo
    /// pausa todavía), así que mide desde ya.
    pub fn anything_sounding(&mut self) -> bool {
        self.sounding(Duration::from_millis(150), Measure::FromNow).map(|v| !v.is_empty()).unwrap_or(false)
    }

    /// Silencia lo que siga sonando después de la pausa. Devuelve las apps silenciadas.
    pub fn mute_sounding(&mut self) -> Vec<Muted> {
        let Ok(list) = self.sounding(Duration::from_millis(300), Measure::AfterPause) else { return Vec::new() };
        let mut out = Vec::new();
        for s in list {
            // Se anota ANTES de silenciar: si el proceso muere en el medio, al reabrir se restaura.
            self.muted.insert(s.id.clone(), s.stable.clone());
            self.save();
            let ok = unsafe { s.control.cast::<ISimpleAudioVolume>().and_then(|v| v.SetMute(true, std::ptr::null())) }.is_ok();
            if ok {
                out.push(Muted { name: process_name(s.pid).unwrap_or_else(|| "una app".into()) });
            } else {
                self.muted.remove(&s.id);
                self.save();
            }
        }
        out
    }

    /// Devuelve el sonido a lo que silenciamos (no a otras sesiones de la misma app).
    ///
    /// Regla: una entrada cuya instancia sigue viva se restaura por instancia. Una entrada sin
    /// instancia viva (la app se cerró y quizá se reabrió; Windows puede recordar el silencio por
    /// app) se restaura por identificador estable, pero solo si ninguna otra instancia viva de ese
    /// estable está en nuestro mapa (caso simple: la app se reinició) y solo las sesiones que estén
    /// silenciadas. Si no aparece nada, la entrada se descarta.
    pub fn unmute_ours(&mut self) -> Vec<Muted> {
        if self.muted.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        if let Ok(list) = self.sessions() {
            let live: HashSet<&str> = list.iter().map(|s| s.id.as_str()).collect();
            // estables con alguna instancia nuestra todavía viva: ahí no se adivina
            let live_ours: HashSet<&str> =
                self.muted.iter().filter(|(id, _)| live.contains(id.as_str())).map(|(_, st)| st.as_str()).collect();
            let orphans: HashSet<&str> = self
                .muted
                .iter()
                .filter(|(id, st)| !live.contains(id.as_str()) && !st.is_empty() && !live_ours.contains(st.as_str()))
                .map(|(_, st)| st.as_str())
                .collect();
            for s in &list {
                let Ok(vol) = s.control.cast::<ISimpleAudioVolume>() else { continue };
                let target = self.muted.contains_key(&s.id)
                    || (!s.stable.is_empty()
                        && orphans.contains(s.stable.as_str())
                        && unsafe { vol.GetMute() }.map(|m| m.as_bool()).unwrap_or(false));
                if target && unsafe { vol.SetMute(false, std::ptr::null()) }.is_ok() {
                    out.push(Muted { name: process_name(s.pid).unwrap_or_else(|| "una app".into()) });
                }
            }
        }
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
        // Una línea por sesión: «instancia<TAB>estable». Formato viejo (sin TAB): solo el estable;
        // como clave no coincide con ninguna instancia viva, así que se restaura por estable.
        self.muted = text
            .lines()
            .filter(|l| !l.trim().is_empty())
            .map(|l| match l.split_once('\t') {
                Some((id, st)) => (id.to_string(), st.to_string()),
                None => (l.to_string(), l.to_string()),
            })
            .collect();
        self.unmute_ours().len()
    }

    fn save(&self) {
        let Some(path) = &self.store else { return };
        if self.muted.is_empty() {
            let _ = std::fs::remove_file(path);
        } else {
            let text: Vec<String> = self.muted.iter().map(|(id, st)| format!("{id}\t{st}")).collect();
            let _ = std::fs::write(path, text.join("\n"));
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Measure {
    /// mide desde el primer instante
    FromNow,
    /// espera antes de cada medición: lo recién pausado ya se calló
    AfterPause,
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
