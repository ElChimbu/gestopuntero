//! Ejecución de acciones de puntero.
//!
//! El motor de gestos (TypeScript) produce acciones tipadas; este crate las convierte en
//! eventos de entrada y las inyecta con `SendInput`. Garantías:
//!
//! * El orden de pulsaciones y liberaciones se conserva aunque se agrupen movimientos.
//! * Nunca se envían dos `leftDown` seguidos ni un `leftUp` sin `leftDown` previo.
//! * Si el botón queda presionado y dejan de llegar lotes (WebView suspendido, cuelgue),
//!   un perro guardián lo libera.
//! * Pausar, liberar o cerrar el ejecutor suelta cualquier botón presionado.
//! * Si el usuario toca el mouse físico, la mano cede el control unos instantes.
//!
//! Las acciones de sistema (multimedia, pantalla completa) no son eventos de mouse: se
//! entregan en orden a un manejador externo.

mod executor;
mod physical;
mod plan;

#[cfg(windows)]
mod win32;

pub use executor::{Executor, ExecutorConfig, ExecutorHooks, ExecutorNotice, ExecutorStats, StatsSnapshot};
pub use physical::{PhysicalActivity, PhysicalFilter};
pub use plan::{plan_batch, InputEvent, Planned, Shortcut};

#[cfg(windows)]
pub use win32::SendInputInjector;

use serde::{Deserialize, Serialize};

/// Acción producida por el motor de gestos. Coordenadas normalizadas (0..1) sobre el
/// escritorio virtual (el rectángulo que envuelve a todos los monitores).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Action {
    Move { x: f64, y: f64 },
    LeftDown { x: f64, y: f64 },
    LeftUp,
    RightClick { x: f64, y: f64 },
    MiddleClick { x: f64, y: f64 },
    Scroll { delta: i32 },
    #[serde(rename = "hscroll")]
    HScroll { delta: i32 },
    MediaToggle,
    FullscreenToggle,
    /// Ctrl + rueda: `steps` > 0 acerca, < 0 aleja (un paso = una muesca)
    Zoom { steps: i32 },
    /// deslizar con dos dedos: la mano fue hacia `dir` (ya en el sentido de la pantalla)
    Swipe { dir: SwipeDir, target: SwipeTarget },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwipeDir {
    Left,
    Right,
}

/// Qué cambia el gesto de deslizar.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwipeTarget {
    /// pestaña siguiente / anterior (Ctrl + Tab, Ctrl + Shift + Tab)
    Tabs,
    /// escritorio virtual (Ctrl + Win + flechas)
    Desktops,
    /// atrás / adelante (teclas de navegador)
    History,
}

/// Acciones que no son de mouse y las ejecuta el proceso nativo por otros medios.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SystemAction {
    MediaToggle,
    FullscreenToggle,
}

/// Destino de los eventos. En Windows es `SendInputInjector`; en pruebas, un registro en memoria.
pub trait Injector: Send + 'static {
    fn inject(&mut self, events: &[InputEvent]) -> Result<(), String>;
}

/// Inyector que no hace nada (plataformas sin SendInput, modo de desarrollo).
#[derive(Default)]
pub struct NoopInjector;

impl Injector for NoopInjector {
    fn inject(&mut self, _events: &[InputEvent]) -> Result<(), String> {
        Ok(())
    }
}

/// Crea el inyector de la plataforma actual.
pub fn platform_injector() -> Box<dyn Injector> {
    #[cfg(windows)]
    {
        Box::new(SendInputInjector)
    }
    #[cfg(not(windows))]
    {
        Box::new(NoopInjector)
    }
}

impl<T: Injector + ?Sized> Injector for Box<T> {
    fn inject(&mut self, events: &[InputEvent]) -> Result<(), String> {
        (**self).inject(events)
    }
}
