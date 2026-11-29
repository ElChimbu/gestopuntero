//! Aplauso → pausar / reanudar la multimedia, con los Controles de Transporte de Medios del
//! sistema (GlobalSystemMediaTransportControls). Es lo mismo que usa el panel de volumen de
//! Windows: funciona con Spotify, navegadores (YouTube, Netflix…), Reproductor multimedia, VLC
//! moderno y cualquier app que se registre en él.

use std::time::{Duration, Instant};

use windows::Media::Control::{
    GlobalSystemMediaTransportControlsSession as Session,
    GlobalSystemMediaTransportControlsSessionManager as Manager,
    GlobalSystemMediaTransportControlsSessionPlaybackStatus as Status,
};

/// Recuerda qué apps pausó el último aplauso para poder reanudarlas con el siguiente.
#[derive(Default)]
pub struct MediaController {
    manager: Option<Manager>,
    paused_by_us: Vec<String>,
    paused_at: Option<Instant>,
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

    /// Si algo suena, lo pausa todo. Si no suena nada, reanuda lo que pausó el aplauso anterior.
    pub fn toggle(&mut self) -> Result<MediaOutcome, String> {
        let result = self.toggle_inner();
        if result.is_err() {
            self.manager = None; // se recrea en el próximo intento
        }
        result.map_err(|e| format!("No se pudo controlar la multimedia: {e}"))
    }

    fn toggle_inner(&mut self) -> windows::core::Result<MediaOutcome> {
        let sessions = self.sessions()?;
        let mut paused = Vec::new();
        for s in &sessions {
            if s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Playing && s.TryPauseAsync()?.join()? {
                paused.push(s.SourceAppUserModelId()?.to_string());
            }
        }
        if !paused.is_empty() {
            let names = paused.iter().map(|a| friendly(a)).collect();
            self.paused_by_us = paused;
            self.paused_at = Some(Instant::now());
            return Ok(MediaOutcome::Paused(names));
        }

        let recent = self.paused_at.is_some_and(|t| t.elapsed() < RESUME_WINDOW);
        if recent && !self.paused_by_us.is_empty() {
            let mut resumed = Vec::new();
            for s in &sessions {
                let id = s.SourceAppUserModelId()?.to_string();
                if self.paused_by_us.contains(&id)
                    && s.GetPlaybackInfo()?.PlaybackStatus()? == Status::Paused
                    && s.TryPlayAsync()?.join()?
                {
                    resumed.push(friendly(&id));
                }
            }
            self.paused_by_us.clear();
            self.paused_at = None;
            if !resumed.is_empty() {
                return Ok(MediaOutcome::Resumed(resumed));
            }
        }
        Ok(MediaOutcome::Nothing)
    }
}
