use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Marca de la última vez que el usuario usó el mouse o el touchpad físico.
/// La escribe un hook de bajo nivel (solo eventos NO inyectados) y la lee el ejecutor.
pub struct PhysicalActivity {
    origin: Instant,
    /// nanosegundos desde `origin` + 1 (0 = nunca)
    last: AtomicU64,
    filter: Mutex<PhysicalFilter>,
}

impl Default for PhysicalActivity {
    fn default() -> Self {
        Self { origin: Instant::now(), last: AtomicU64::new(0), filter: Mutex::new(PhysicalFilter::default()) }
    }
}

impl PhysicalActivity {
    pub fn mark(&self) {
        let ns = self.origin.elapsed().as_nanos() as u64 + 1;
        self.last.store(ns, Ordering::Relaxed);
    }

    /// Movimiento físico de (dx, dy) píxeles: cuenta solo si es un desplazamiento real.
    pub fn moved(&self, dx: i32, dy: i32) {
        let now = self.origin.elapsed();
        let real = self.filter.lock().map(|mut f| f.on_delta(dx, dy, now)).unwrap_or(true);
        if real {
            self.mark();
        }
    }

    /// Botón o rueda físicos: siempre cuentan.
    pub fn clicked(&self) {
        self.mark();
    }

    /// ¿Hubo actividad física en los últimos `within`?
    pub fn recent(&self, within: Duration) -> bool {
        let last = self.last.load(Ordering::Relaxed);
        if last == 0 {
            return false;
        }
        let now = self.origin.elapsed().as_nanos() as u64 + 1;
        now.saturating_sub(last) <= within.as_nanos() as u64
    }
}

/// Distingue un movimiento intencional del mouse de un temblor del sensor o de la mesa: suma
/// los desplazamientos físicos (como vector, así un vaivén se cancela) y pide unos píxeles netos.
/// Trabaja con desplazamientos y no con posiciones porque el cursor también lo mueve la mano.
#[derive(Debug)]
pub struct PhysicalFilter {
    acc: (i64, i64),
    last_event: Duration,
    /// píxeles netos para considerar que el usuario movió el mouse
    pub threshold_px: i64,
    /// sin eventos durante este tiempo, se empieza a sumar de nuevo
    pub rest: Duration,
}

impl Default for PhysicalFilter {
    fn default() -> Self {
        Self { acc: (0, 0), last_event: Duration::ZERO, threshold_px: 6, rest: Duration::from_millis(400) }
    }
}

impl PhysicalFilter {
    /// Devuelve `true` si este movimiento es un uso real del mouse.
    pub fn on_delta(&mut self, dx: i32, dy: i32, now: Duration) -> bool {
        if now.saturating_sub(self.last_event) > self.rest {
            self.acc = (0, 0);
        }
        self.last_event = now;
        self.acc.0 += dx as i64;
        self.acc.1 += dy as i64;
        let t = self.threshold_px;
        if self.acc.0 * self.acc.0 + self.acc.1 * self.acc.1 >= t * t {
            self.acc = (0, 0);
            true
        } else {
            false
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marca_y_expira() {
        let p = PhysicalActivity::default();
        assert!(!p.recent(Duration::from_secs(10)));
        p.clicked();
        assert!(p.recent(Duration::from_millis(100)));
        std::thread::sleep(Duration::from_millis(30));
        assert!(!p.recent(Duration::from_millis(10)));
    }

    #[test]
    fn un_temblor_de_pocos_pixeles_no_cuenta() {
        let mut f = PhysicalFilter::default();
        let ms = Duration::from_millis;
        // el sensor oscila ±2 px durante un segundo
        for i in 0..100u64 {
            let d = if i % 2 == 0 { 4 } else { -4 };
            assert!(!f.on_delta(d, -d / 2, ms(i * 10)));
        }
    }

    #[test]
    fn un_movimiento_real_cuenta_enseguida() {
        let mut f = PhysicalFilter::default();
        let ms = Duration::from_millis;
        assert!(!f.on_delta(3, 0, ms(0)));
        assert!(f.on_delta(5, 1, ms(8)));
        assert!(!f.on_delta(3, 0, ms(16)));
        assert!(f.on_delta(4, 0, ms(24))); // sigue moviéndose: sigue contando
    }

    #[test]
    fn despues_de_un_reposo_vuelve_a_pedir_desplazamiento() {
        let mut f = PhysicalFilter::default();
        let ms = Duration::from_millis;
        f.on_delta(4, 0, ms(0));
        // un segundo quieto y un saltito de 3 px (golpe en la mesa): no suma con lo anterior
        assert!(!f.on_delta(3, 0, ms(1000)));
        assert!(!f.on_delta(-2, 1, ms(1010)));
    }
}
