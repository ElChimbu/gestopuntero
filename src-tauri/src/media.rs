//! Aplauso → pausar / reanudar la multimedia, con los Controles de Transporte de Medios del
//! sistema (GlobalSystemMediaTransportControls). Es lo mismo que usa el panel de volumen de
//! Windows: funciona con Spotify, navegadores (YouTube, Netflix…), Reproductor multimedia, VLC
//! moderno y cualquier app que se registre en él. Lo que siga sonando después (juegos,
//! reproductores viejos, llamadas…) se silencia desde el Mezclador de volumen.

use std::path::PathBuf;
use std::time::{Duration, Instant};

use crate::audio_sessions::AudioSessions;

use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};

/// Recuerda qué apps pausó el último aplauso para poder reanudarlas con el siguiente.
pub struct MediaController {
    manager: Option<Manager>,
    paused_by_us: Vec<String>,
    paused_at: Option<Instant>,
    audio: AudioSessions,
}

/// Lo que pasó, para mostrarlo en pantalla.
pub enum MediaOutcome {
    Paused(Vec<String>),
    Resumed(Vec<String>),
    Nothing,
}

const RESUME_WINDOW: Duration = Duration::from_secs(60 * 60);

fn friendly(app_id: &str) -> String {
    // "Spotify.exe", "Chrome", "Microsoft.ZuneMusic_8wekyb3d8bbwe!Microsoft.ZuneMusic"
    let base = app_id.split('!').next().unwrap_or(app_id);
    let base = base.split('_').next().unwrap_or(base);
    let base = base.trim_end_matches(".exe").trim_end_matches(".EXE");
    let base = base.rsplit('\\').next().unwrap_or(base);
    match base.to_ascii_lowercase().as_str() {
        "chrome" => "Chrome".into(),
        "msedge" => "Edge".into(),
        "firefox" | "308046b0af4a39cb" => "Firefox".into(),
        "spotify" => "Spotify".into(),
        "microsoft.zunemusic" | "microsoft.media.player" => "Reproductor multimedia".into(),
        "microsoft.zunevideo" => "Películas y TV".into(),
        "vlc" => "VLC".into(),
        _ => base.to_string(),
    }
}

impl MediaController {
    /// `muted_store`: archivo donde se anotan las apps silenciadas (ver audio_sessions.rs).
    pub fn new(muted_store: Option<PathBuf>) -> Self {
        Self { manager: None, paused_by_us: Vec::new(), paused_at: None, audio: AudioSessions::new(muted_store) }
    }

    /// Devuelve el sonido a lo que haya quedado silenciado de una ejecución anterior.
    pub fn restore_after_crash(&mut self) -> usize {
        self.audio.restore_after_crash()
    }

    fn manager(&mut self) -> windows::core::Result<&Manager> {
        if self.manager.is_none() {
            self.manager = Some(Manager::RequestAsync()?.join()?);
        }
        Ok(self.manager.as_ref().unwrap())
    }

    fn sessions(&mut self) -> windows::core::Result<Vec<Session>> {
        let list = self.manager()?.GetSessions()?;
        let mut out = Vec::new();
        for i in 0..list.Size()? {
            out.push(list.GetAt(i)?);
        }
        Ok(out)
    }

    /// Si algo suena, lo pausa todo (y con `mute_others` silencia lo que no se pausó). Si no suena
    /// nada, reanuda y devuelve el sonido a lo que pausó o silenció el aplauso anterior.
    pub fn toggle(&mut self, mute_others: bool) -> Result<MediaOutcome, String> {
        // Los controles multimedia pueden fallar (servicio reiniciándose) sin que eso impida
        // silenciar o desilenciar.
        let sessions = match self.sessions() {
            Ok(s) => s,
            Err(e) => {
                self.manager = None; // se recrea en el próximo intento
                if !mute_others {
                    return Err(format!("No se pudo controlar la multimedia: {e}"));
                }
                Vec::new()
            }
        };
        self.toggle_with(&sessions, mute_others)
            .map_err(|e| format!("No se pudo controlar la multimedia: {e}"))
    }

    fn toggle_with(&mut self, sessions: &[Session], mute_others: bool) -> windows::core::Result<MediaOutcome> {
        let mut paused = Vec::new();
        for s in sessions {
            if s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing && s.TryPauseAsync()?.join()? {
                paused.push(s.SourceAppUserModelId()?.to_string());
            }
        }
        let others_sounding = mute_others && paused.is_empty() && self.audio.anything_sounding();
        if !paused.is_empty() || others_sounding {
            // mute_sounding mide durante 300 ms: le da tiempo a lo pausado a callarse.
            let muted = if mute_others { self.audio.mute_sounding() } else { Vec::new() };
            let mut names: Vec<String> = paused.iter().map(|a| friendly(a)).collect();
            for m in muted {
                let n = format!("{} (silenciado)", m.name);
                if !names.contains(&n) {
                    names.push(n);
                }
            }
            if !paused.is_empty() {
                self.paused_by_us = paused;
                self.paused_at = Some(Instant::now());
            }
            if !names.is_empty() {
                return Ok(MediaOutcome::Paused(names));
            }
        }

        let mut resumed = Vec::new();
        let recent = self.paused_at.is_some_and(|t| t.elapsed() < RESUME_WINDOW);
        if recent && !self.paused_by_us.is_empty() {
            for s in sessions {
                let id = s.SourceAppUserModelId()?.to_string();
                if self.paused_by_us.contains(&id)
                    && s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Paused
                    && s.TryPlayAsync()?.join()?
                {
                    resumed.push(friendly(&id));
                }
            }
        }
        self.paused_by_us.clear();
        self.paused_at = None;
        // Lo silenciado se restaura siempre, aunque haya pasado más de una hora.
        if self.audio.has_muted() {
            for m in self.audio.unmute_ours() {
                if !resumed.contains(&m.name) {
                    resumed.push(m.name);
                }
            }
        }
        if !resumed.is_empty() {
            return Ok(MediaOutcome::Resumed(resumed));
        }
        Ok(MediaOutcome::Nothing)
    }
}
