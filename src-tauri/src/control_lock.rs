//! Llave de gestos: con una llave configurada, el control queda bloqueado cada vez que se pausa y
//! reactivarlo (botón, atajo, bandeja, «T» u ojos) pide la llave. La comparación de la secuencia
//! y del PIN la hace la interfaz (con hashes); acá solo se decide si un pedido de activar pasa o
//! tiene que esperar la llave. No es seguridad fuerte: evita reactivar sin querer o sin saberla.

use std::sync::atomic::{AtomicBool, Ordering};

#[derive(Default)]
pub struct ControlLock {
    /// la interfaz ya dijo si hay llave (hasta entonces no se activa: podría haberla)
    reported: AtomicBool,
    configured: AtomicBool,
    locked: AtomicBool,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Gate {
    /// el cambio se aplica
    Apply,
    /// activar espera la llave
    NeedKey,
    /// la app está arrancando y todavía no se sabe si hay llave: activar no pasa
    NotReady,
}

impl ControlLock {
    /// La interfaz avisa si hay llave. Con el control en pausa queda bloqueado enseguida; activo,
    /// se bloquea en la próxima pausa.
    pub fn set_configured(&self, on: bool, enabled: bool) {
        self.configured.store(on, Ordering::SeqCst);
        self.locked.store(on && !enabled, Ordering::SeqCst);
        self.reported.store(true, Ordering::SeqCst);
    }

    pub fn gate(&self, on: bool) -> Gate {
        if on && !self.reported.load(Ordering::SeqCst) {
            Gate::NotReady
        } else if on && self.configured.load(Ordering::SeqCst) && self.locked.load(Ordering::SeqCst) {
            Gate::NeedKey
        } else {
            Gate::Apply
        }
    }

    /// Después de aplicar un cambio: pausar vuelve a bloquear.
    pub fn applied(&self, on: bool) {
        if !on && self.configured.load(Ordering::SeqCst) {
            self.locked.store(true, Ordering::SeqCst);
        }
    }

    /// La llave o el PIN se comprobaron: el próximo pedido de activar pasa.
    pub fn unlock(&self) {
        self.locked.store(false, Ordering::SeqCst);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn al_arrancar_no_activa_hasta_saber_si_hay_llave() {
        let l = ControlLock::default();
        assert_eq!(l.gate(true), Gate::NotReady);
        assert_eq!(l.gate(false), Gate::Apply);
        l.set_configured(false, false);
        assert_eq!(l.gate(true), Gate::Apply);
    }

    #[test]
    fn sin_llave_todo_pasa() {
        let l = ControlLock::default();
        l.set_configured(false, false);
        assert_eq!(l.gate(true), Gate::Apply);
        l.applied(false);
        assert_eq!(l.gate(true), Gate::Apply);
    }

    #[test]
    fn con_llave_activar_espera_hasta_desbloquear() {
        let l = ControlLock::default();
        l.set_configured(true, false);
        assert_eq!(l.gate(true), Gate::NeedKey);
        // pausar nunca pide la llave
        assert_eq!(l.gate(false), Gate::Apply);
        l.unlock();
        assert_eq!(l.gate(true), Gate::Apply);
        l.applied(true);
        // al pausar se vuelve a bloquear
        l.applied(false);
        assert_eq!(l.gate(true), Gate::NeedKey);
    }

    #[test]
    fn crear_la_llave_con_el_control_activo_bloquea_en_la_proxima_pausa() {
        let l = ControlLock::default();
        l.set_configured(true, true);
        assert_eq!(l.gate(true), Gate::Apply);
        l.applied(false);
        assert_eq!(l.gate(true), Gate::NeedKey);
        // quitar la llave desbloquea
        l.set_configured(false, false);
        assert_eq!(l.gate(true), Gate::Apply);
    }
}
