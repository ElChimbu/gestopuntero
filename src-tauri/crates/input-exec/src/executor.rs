use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use crate::{plan_batch_held, Action, Held, InputEvent, Injector, PhysicalActivity, SwitcherKey, SystemAction};

/// Eventos que sueltan todo lo apretado (botón y Alt del selector de ventanas).
/// Cancelar el selector (Esc) es más seguro que elegir una ventana a ciegas.
fn release_events(held: &mut Held) -> Vec<InputEvent> {
    let mut ev = Vec::new();
    if held.left {
        ev.push(InputEvent::LeftUp);
    }
    if held.alt {
        ev.push(InputEvent::Switcher(SwitcherKey::Cancel));
    }
    *held = Held::default();
    ev
}

#[derive(Debug, Clone)]
pub struct ExecutorConfig {
    /// Si el botón está presionado y no llega ningún lote durante este tiempo, se suelta.
    pub watchdog: Duration,
    /// Tiempo que la mano cede el control después de usar el mouse físico.
    pub physical_grace: Duration,
}

impl Default for ExecutorConfig {
    fn default() -> Self {
        Self { watchdog: Duration::from_millis(700), physical_grace: Duration::from_millis(1200) }
    }
}

/// Avisos del ejecutor para mostrar al usuario.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExecutorNotice {
    /// El usuario tomó el mouse físico: los gestos ceden el control.
    PhysicalTakeover,
    /// El perro guardián soltó un botón (o Alt del selector de ventanas) que había quedado presionado.
    WatchdogRelease,
}

/// Conexiones opcionales con el resto de la app.
#[derive(Default)]
pub struct ExecutorHooks {
    pub physical: Option<Arc<PhysicalActivity>>,
    pub on_system: Option<Box<dyn FnMut(SystemAction) + Send>>,
    pub on_notice: Option<Box<dyn FnMut(ExecutorNotice) + Send>>,
}

/// Contadores para diagnóstico.
#[derive(Default)]
pub struct ExecutorStats {
    pub batches: AtomicU64,
    pub events: AtomicU64,
    pub injection_errors: AtomicU64,
    pub watchdog_releases: AtomicU64,
    pub physical_drops: AtomicU64,
    pub left_down: AtomicBool,
    pub switcher_open: AtomicBool,
}

#[derive(Debug, Clone, Copy, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatsSnapshot {
    pub batches: u64,
    pub events: u64,
    pub injection_errors: u64,
    pub watchdog_releases: u64,
    pub physical_drops: u64,
    pub left_down: bool,
    pub switcher_open: bool,
}

impl ExecutorStats {
    pub fn snapshot(&self) -> StatsSnapshot {
        StatsSnapshot {
            batches: self.batches.load(Ordering::Relaxed),
            events: self.events.load(Ordering::Relaxed),
            injection_errors: self.injection_errors.load(Ordering::Relaxed),
            watchdog_releases: self.watchdog_releases.load(Ordering::Relaxed),
            physical_drops: self.physical_drops.load(Ordering::Relaxed),
            left_down: self.left_down.load(Ordering::Relaxed),
            switcher_open: self.switcher_open.load(Ordering::Relaxed),
        }
    }
}

enum Command {
    Batch(Vec<Action>),
    SetEnabled(bool),
    SetPhysicalPriority(bool),
    ReleaseAll(Option<Sender<()>>),
    Shutdown(Sender<()>),
}

/// Ejecutor en un hilo propio: los lotes se procesan en el orden en que llegan.
pub struct Executor {
    tx: Sender<Command>,
    stats: Arc<ExecutorStats>,
    thread: Option<JoinHandle<()>>,
}

impl Executor {
    pub fn spawn<I: Injector>(injector: I, config: ExecutorConfig) -> Self {
        Self::spawn_with(injector, config, ExecutorHooks::default())
    }

    pub fn spawn_with<I: Injector>(injector: I, config: ExecutorConfig, hooks: ExecutorHooks) -> Self {
        let (tx, rx) = mpsc::channel::<Command>();
        let stats = Arc::new(ExecutorStats::default());
        let st = stats.clone();
        let thread = std::thread::Builder::new()
            .name("input-exec".into())
            .spawn(move || {
                let mut injector = injector;
                let ExecutorHooks { physical, mut on_system, mut on_notice } = hooks;
                let mut held = Held::default();
                let mut enabled = false;
                let mut physical_priority = true;
                let mut was_physical = false;
                let mut last_batch = Instant::now();
                let tick = Duration::from_millis(50).min(config.watchdog / 2);

                let mut send = |events: &[InputEvent], st: &ExecutorStats| {
                    if events.is_empty() {
                        return;
                    }
                    st.events.fetch_add(events.len() as u64, Ordering::Relaxed);
                    if injector.inject(events).is_err() {
                        st.injection_errors.fetch_add(1, Ordering::Relaxed);
                    }
                };
                let mut notice = |n: ExecutorNotice| {
                    if let Some(cb) = on_notice.as_mut() {
                        cb(n);
                    }
                };

                loop {
                    let cmd = rx.recv_timeout(tick);

                    // ¿El usuario está usando el mouse físico? (se evalúa con cada comando)
                    let physical_now = physical_priority
                        && physical.as_ref().is_some_and(|p| p.recent(config.physical_grace));
                    if physical_now && !was_physical && enabled {
                        notice(ExecutorNotice::PhysicalTakeover);
                    }
                    was_physical = physical_now;
                    if physical_now && (held.left || held.alt) {
                        // Agarró el mouse en pleno arrastre o con el selector de ventanas abierto:
                        // soltamos nuestro botón y cancelamos el selector.
                        send(&release_events(&mut held), &st);
                    }

                    match cmd {
                        Ok(Command::Batch(actions)) => {
                            last_batch = Instant::now();
                            st.batches.fetch_add(1, Ordering::Relaxed);
                            if enabled {
                                let planned = plan_batch_held(&actions, &mut held);
                                if physical_now {
                                    let before = planned.events.len();
                                    let kept: Vec<InputEvent> =
                                        planned.events.into_iter().filter(|e| !e.is_pointer()).collect();
                                    st.physical_drops.fetch_add((before - kept.len()) as u64, Ordering::Relaxed);
                                    // lo que se apretó en este lote se descartó: no queda nada apretado
                                    held = Held::default();
                                    send(&kept, &st);
                                } else {
                                    send(&planned.events, &st);
                                }
                                if let Some(cb) = on_system.as_mut() {
                                    for s in planned.system {
                                        // con el mouse físico en uso, la perilla de volumen también cede
                                        if physical_now && matches!(s, SystemAction::Volume(_)) {
                                            st.physical_drops.fetch_add(1, Ordering::Relaxed);
                                            continue;
                                        }
                                        cb(s);
                                    }
                                }
                            }
                        }
                        Ok(Command::SetEnabled(on)) => {
                            if !on {
                                send(&release_events(&mut held), &st);
                            }
                            enabled = on;
                            last_batch = Instant::now();
                        }
                        Ok(Command::SetPhysicalPriority(on)) => physical_priority = on,
                        Ok(Command::ReleaseAll(ack)) => {
                            send(&release_events(&mut held), &st);
                            if let Some(ack) = ack {
                                let _ = ack.send(());
                            }
                        }
                        Ok(Command::Shutdown(ack)) => {
                            send(&release_events(&mut held), &st);
                            st.left_down.store(false, Ordering::Relaxed);
                            st.switcher_open.store(false, Ordering::Relaxed);
                            let _ = ack.send(());
                            return;
                        }
                        Err(RecvTimeoutError::Timeout) => {}
                        Err(RecvTimeoutError::Disconnected) => {
                            send(&release_events(&mut held), &st);
                            st.left_down.store(false, Ordering::Relaxed);
                            st.switcher_open.store(false, Ordering::Relaxed);
                            return;
                        }
                    }
                    if (held.left || held.alt) && last_batch.elapsed() >= config.watchdog {
                        st.watchdog_releases.fetch_add(1, Ordering::Relaxed);
                        send(&release_events(&mut held), &st);
                        notice(ExecutorNotice::WatchdogRelease);
                    }
                    st.left_down.store(held.left, Ordering::Relaxed);
                    st.switcher_open.store(held.alt, Ordering::Relaxed);
                }
            })
            .expect("no se pudo crear el hilo de entrada");
        Self { tx, stats, thread: Some(thread) }
    }

    /// Encola un lote. Un lote vacío sirve de latido para el perro guardián.
    pub fn submit(&self, actions: Vec<Action>) {
        let _ = self.tx.send(Command::Batch(actions));
    }

    pub fn set_enabled(&self, on: bool) {
        let _ = self.tx.send(Command::SetEnabled(on));
    }

    /// Activa o desactiva la prioridad del mouse físico.
    pub fn set_physical_priority(&self, on: bool) {
        let _ = self.tx.send(Command::SetPhysicalPriority(on));
    }

    /// Suelta cualquier botón presionado sin esperar.
    pub fn release_all(&self) {
        let _ = self.tx.send(Command::ReleaseAll(None));
    }

    /// Suelta cualquier botón presionado y espera a que se haya inyectado (máx. `timeout`).
    pub fn release_all_blocking(&self, timeout: Duration) -> bool {
        let (ack_tx, ack_rx) = mpsc::channel();
        if self.tx.send(Command::ReleaseAll(Some(ack_tx))).is_err() {
            return false;
        }
        ack_rx.recv_timeout(timeout).is_ok()
    }

    pub fn stats(&self) -> StatsSnapshot {
        self.stats.snapshot()
    }

    /// Detiene el hilo liberando botones.
    pub fn shutdown(&mut self, timeout: Duration) {
        let (ack_tx, ack_rx) = mpsc::channel();
        if self.tx.send(Command::Shutdown(ack_tx)).is_ok() {
            let _ = ack_rx.recv_timeout(timeout);
        }
        if let Some(t) = self.thread.take() {
            let _ = t.join();
        }
    }
}

impl Drop for Executor {
    fn drop(&mut self) {
        if self.thread.is_some() {
            self.shutdown(Duration::from_millis(300));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Action::*;
    use std::sync::Mutex;

    #[derive(Clone, Default)]
    struct Recorder(Arc<Mutex<Vec<InputEvent>>>);

    impl Injector for Recorder {
        fn inject(&mut self, events: &[InputEvent]) -> Result<(), String> {
            self.0.lock().unwrap().extend_from_slice(events);
            Ok(())
        }
    }

    impl Recorder {
        fn take(&self) -> Vec<InputEvent> {
            std::mem::take(&mut *self.0.lock().unwrap())
        }
    }

    fn settle() {
        std::thread::sleep(Duration::from_millis(60));
    }

    #[test]
    fn no_ejecuta_en_pausa() {
        let rec = Recorder::default();
        let ex = Executor::spawn(rec.clone(), ExecutorConfig::default());
        ex.submit(vec![Move { x: 0.5, y: 0.5 }, LeftDown { x: 0.5, y: 0.5 }]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert!(rec.take().is_empty());
    }

    #[test]
    fn conserva_el_orden_entre_lotes() {
        let rec = Recorder::default();
        let ex = Executor::spawn(rec.clone(), ExecutorConfig::default());
        ex.set_enabled(true);
        ex.submit(vec![Move { x: 0.1, y: 0.1 }, LeftDown { x: 0.2, y: 0.2 }]);
        ex.submit(vec![Move { x: 0.3, y: 0.3 }, Move { x: 0.4, y: 0.4 }]);
        ex.submit(vec![LeftUp, Scroll { delta: 120 }]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(
            rec.take(),
            vec![
                InputEvent::LeftDown { x: 0.2, y: 0.2 },
                InputEvent::MoveTo { x: 0.4, y: 0.4 },
                InputEvent::LeftUp,
                InputEvent::Wheel(120),
            ]
        );
    }

    #[test]
    fn pausar_libera_el_boton() {
        let rec = Recorder::default();
        let ex = Executor::spawn(rec.clone(), ExecutorConfig::default());
        ex.set_enabled(true);
        ex.submit(vec![LeftDown { x: 0.5, y: 0.5 }]);
        ex.set_enabled(false);
        ex.submit(vec![Move { x: 0.9, y: 0.9 }]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(rec.take(), vec![InputEvent::LeftDown { x: 0.5, y: 0.5 }, InputEvent::LeftUp]);
    }

    #[test]
    fn el_perro_guardian_suelta_si_dejan_de_llegar_lotes() {
        let rec = Recorder::default();
        let ex = Executor::spawn(
            rec.clone(),
            ExecutorConfig { watchdog: Duration::from_millis(150), ..Default::default() },
        );
        ex.set_enabled(true);
        ex.submit(vec![LeftDown { x: 0.5, y: 0.5 }]);
        for _ in 0..4 {
            std::thread::sleep(Duration::from_millis(60));
            ex.submit(vec![]);
        }
        settle();
        assert_eq!(rec.take(), vec![InputEvent::LeftDown { x: 0.5, y: 0.5 }]);
        std::thread::sleep(Duration::from_millis(300));
        assert_eq!(rec.take(), vec![InputEvent::LeftUp]);
        assert_eq!(ex.stats().watchdog_releases, 1);
        assert!(!ex.stats().left_down);
    }

    #[test]
    fn cerrar_el_ejecutor_libera_el_boton() {
        let rec = Recorder::default();
        let mut ex = Executor::spawn(rec.clone(), ExecutorConfig::default());
        ex.set_enabled(true);
        ex.submit(vec![LeftDown { x: 0.5, y: 0.5 }]);
        ex.shutdown(Duration::from_secs(1));
        assert_eq!(rec.take(), vec![InputEvent::LeftDown { x: 0.5, y: 0.5 }, InputEvent::LeftUp]);
    }

    #[test]
    fn el_mouse_fisico_tiene_prioridad_y_suelta_el_arrastre() {
        let rec = Recorder::default();
        let physical = Arc::new(PhysicalActivity::default());
        let notices = Arc::new(Mutex::new(Vec::new()));
        let n2 = notices.clone();
        let ex = Executor::spawn_with(
            rec.clone(),
            ExecutorConfig { physical_grace: Duration::from_millis(200), ..Default::default() },
            ExecutorHooks {
                physical: Some(physical.clone()),
                on_notice: Some(Box::new(move |n| n2.lock().unwrap().push(n))),
                ..Default::default()
            },
        );
        ex.set_enabled(true);
        ex.submit(vec![LeftDown { x: 0.5, y: 0.5 }]);
        settle();
        physical.mark(); // el usuario mueve el mouse real
        ex.submit(vec![Move { x: 0.6, y: 0.6 }, Scroll { delta: 120 }]);
        settle();
        assert_eq!(rec.take(), vec![InputEvent::LeftDown { x: 0.5, y: 0.5 }, InputEvent::LeftUp]);
        assert_eq!(*notices.lock().unwrap(), vec![ExecutorNotice::PhysicalTakeover]);
        // pasado el margen, la mano vuelve a controlar
        std::thread::sleep(Duration::from_millis(250));
        ex.submit(vec![Move { x: 0.7, y: 0.7 }]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(rec.take(), vec![InputEvent::MoveTo { x: 0.7, y: 0.7 }]);
    }

    #[test]
    fn durante_la_cesion_se_descartan_zoom_y_atajos_pero_pasa_el_leftup() {
        let rec = Recorder::default();
        let physical = Arc::new(PhysicalActivity::default());
        let ex = Executor::spawn_with(
            rec.clone(),
            ExecutorConfig { physical_grace: Duration::from_secs(5), ..Default::default() },
            ExecutorHooks { physical: Some(physical.clone()), ..Default::default() },
        );
        ex.set_enabled(true);
        ex.submit(vec![LeftDown { x: 0.5, y: 0.5 }]);
        settle();
        physical.mark();
        ex.submit(vec![
            Zoom { steps: 1 },
            Swipe { dir: crate::SwipeDir::Right, target: crate::SwipeTarget::Tabs },
            LeftUp,
            Zoom { steps: -1 },
        ]);
        settle();
        // LeftDown original y el LeftUp (por la toma del mouse); nada de Ctrl+rueda ni teclas.
        let got = rec.take();
        assert_eq!(got, vec![InputEvent::LeftDown { x: 0.5, y: 0.5 }, InputEvent::LeftUp]);
        assert!(ex.stats().physical_drops >= 2);
        // un LeftUp que llega en el lote durante la cesión también pasa
        let ev = [InputEvent::CtrlWheel(120), InputEvent::Keys(crate::Shortcut::Back), InputEvent::LeftUp];
        let kept: Vec<InputEvent> = ev.into_iter().filter(|e| !e.is_pointer()).collect();
        assert_eq!(kept, vec![InputEvent::LeftUp]);
    }

    const OPEN: InputEvent = InputEvent::Switcher(SwitcherKey::Open);
    const CANCEL: InputEvent = InputEvent::Switcher(SwitcherKey::Cancel);

    #[test]
    fn selector_de_ventanas_abre_recorre_y_elige() {
        let rec = Recorder::default();
        let ex = Executor::spawn(rec.clone(), ExecutorConfig::default());
        ex.set_enabled(true);
        ex.submit(vec![SwitcherOpen, SwitcherStep { dir: crate::SwitcherDir::Next }]);
        settle();
        assert!(ex.stats().switcher_open);
        ex.submit(vec![SwitcherClose { accept: true }]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(
            rec.take(),
            vec![OPEN, InputEvent::Switcher(SwitcherKey::Next), InputEvent::Switcher(SwitcherKey::Accept)]
        );
        assert!(!ex.stats().switcher_open);
    }

    #[test]
    fn pausar_liberar_y_cerrar_cancelan_el_selector() {
        let rec = Recorder::default();
        let mut ex = Executor::spawn(rec.clone(), ExecutorConfig::default());
        ex.set_enabled(true);
        ex.submit(vec![SwitcherOpen]);
        ex.set_enabled(false);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(rec.take(), vec![OPEN, CANCEL]);

        ex.set_enabled(true);
        ex.submit(vec![SwitcherOpen]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(rec.take(), vec![OPEN, CANCEL]);

        ex.submit(vec![SwitcherOpen]);
        ex.shutdown(Duration::from_secs(1));
        assert_eq!(rec.take(), vec![OPEN, CANCEL]);
    }

    #[test]
    fn el_perro_guardian_cancela_el_selector() {
        let rec = Recorder::default();
        let ex = Executor::spawn(
            rec.clone(),
            ExecutorConfig { watchdog: Duration::from_millis(150), ..Default::default() },
        );
        ex.set_enabled(true);
        ex.submit(vec![SwitcherOpen]);
        std::thread::sleep(Duration::from_millis(400));
        assert_eq!(rec.take(), vec![OPEN, CANCEL]);
        assert_eq!(ex.stats().watchdog_releases, 1);
        assert!(!ex.stats().switcher_open);
    }

    #[test]
    fn el_mouse_fisico_cancela_el_selector() {
        let rec = Recorder::default();
        let physical = Arc::new(PhysicalActivity::default());
        let ex = Executor::spawn_with(
            rec.clone(),
            ExecutorConfig { physical_grace: Duration::from_secs(5), ..Default::default() },
            ExecutorHooks { physical: Some(physical.clone()), ..Default::default() },
        );
        ex.set_enabled(true);
        ex.submit(vec![SwitcherOpen]);
        settle();
        physical.mark();
        // durante la cesión nada vuelve a abrirlo ni a elegir
        ex.submit(vec![SwitcherStep { dir: crate::SwitcherDir::Next }, SwitcherClose { accept: true }]);
        ex.submit(vec![SwitcherOpen]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(rec.take(), vec![OPEN, CANCEL]);
        assert!(!ex.stats().switcher_open);
    }

    #[test]
    fn el_volumen_cede_al_mouse_fisico() {
        let rec = Recorder::default();
        let physical = Arc::new(PhysicalActivity::default());
        let got = Arc::new(Mutex::new(Vec::new()));
        let g2 = got.clone();
        let ex = Executor::spawn_with(
            rec.clone(),
            ExecutorConfig { physical_grace: Duration::from_millis(200), ..Default::default() },
            ExecutorHooks {
                physical: Some(physical.clone()),
                on_system: Some(Box::new(move |s| g2.lock().unwrap().push(s))),
                ..Default::default()
            },
        );
        ex.set_enabled(true);
        ex.submit(vec![Volume { steps: 1 }]);
        settle();
        physical.mark();
        ex.submit(vec![Volume { steps: 1 }, MediaToggle]);
        settle();
        std::thread::sleep(Duration::from_millis(250));
        ex.submit(vec![Volume { steps: -1 }]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(
            *got.lock().unwrap(),
            vec![SystemAction::Volume(1), SystemAction::MediaToggle, SystemAction::Volume(-1)]
        );
    }

    #[test]
    fn las_acciones_de_sistema_llegan_en_orden() {
        let rec = Recorder::default();
        let got = Arc::new(Mutex::new(Vec::new()));
        let g2 = got.clone();
        let ex = Executor::spawn_with(
            rec.clone(),
            ExecutorConfig::default(),
            ExecutorHooks { on_system: Some(Box::new(move |s| g2.lock().unwrap().push(s))), ..Default::default() },
        );
        ex.set_enabled(true);
        ex.submit(vec![MediaToggle, Move { x: 0.1, y: 0.1 }, FullscreenToggle]);
        assert!(ex.release_all_blocking(Duration::from_secs(1)));
        assert_eq!(*got.lock().unwrap(), vec![SystemAction::MediaToggle, SystemAction::FullscreenToggle]);
        assert_eq!(rec.take(), vec![InputEvent::MoveTo { x: 0.1, y: 0.1 }]);
    }
}
