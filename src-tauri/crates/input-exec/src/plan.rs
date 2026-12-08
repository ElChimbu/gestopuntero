use crate::{Action, SwipeDir, SwipeTarget, SwitcherDir, SystemAction};

/// Atajos de teclado que puede disparar un gesto.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shortcut {
    NextTab,
    PrevTab,
    NextDesktop,
    PrevDesktop,
    Back,
    Forward,
    /// atajo de un gesto propio: `mods` = bits de `MOD_*`, `vk` ya validada con `hotkey_vk_allowed`
    Custom { mods: u8, vk: u16 },
}

pub const MOD_CTRL: u8 = 1;
pub const MOD_ALT: u8 = 2;
pub const MOD_SHIFT: u8 = 4;
pub const MOD_WIN: u8 = 8;

/// Teclas que puede disparar un gesto propio: letras, números, F1–F12, edición, navegación,
/// Impr Pant y multimedia. Nunca botones del mouse ni modificadores sueltos (quedarían apretados).
pub fn hotkey_vk_allowed(vk: u16) -> bool {
    matches!(vk,
        0x41..=0x5A // A–Z
        | 0x30..=0x39 // 0–9
        | 0x70..=0x7B // F1–F12
        | 0x08 | 0x09 | 0x0D | 0x1B | 0x20 // Retroceso, Tab, Enter, Esc, espacio
        | 0x21..=0x28 // RePág, AvPág, Fin, Inicio, flechas
        | 0x2C | 0x2D | 0x2E // Impr Pant, Insert, Supr
        | 0xAD..=0xB3 // silencio, volumen, multimedia
    )
}

impl Shortcut {
    pub fn for_swipe(dir: SwipeDir, target: SwipeTarget) -> Shortcut {
        match (target, dir) {
            (SwipeTarget::Tabs, SwipeDir::Right) => Shortcut::NextTab,
            (SwipeTarget::Tabs, SwipeDir::Left) => Shortcut::PrevTab,
            (SwipeTarget::Desktops, SwipeDir::Right) => Shortcut::NextDesktop,
            (SwipeTarget::Desktops, SwipeDir::Left) => Shortcut::PrevDesktop,
            // la mano hacia la izquierda vuelve atrás, como pasar páginas
            (SwipeTarget::History, SwipeDir::Left) => Shortcut::Back,
            (SwipeTarget::History, SwipeDir::Right) => Shortcut::Forward,
        }
    }
}

/// Teclas del selector de ventanas (Alt + Tab). Alt queda apretado entre `Open` y `Accept`/`Cancel`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SwitcherKey {
    /// Alt abajo (queda apretado) + Tab
    Open,
    /// Tab
    Next,
    /// Mayús + Tab
    Prev,
    /// soltar Alt: elige la ventana marcada
    Accept,
    /// Esc y soltar Alt: vuelve a la ventana de antes
    Cancel,
}

/// Lo que este proceso tiene apretado en Windows.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct Held {
    pub left: bool,
    /// Alt del selector de ventanas
    pub alt: bool,
}

/// Evento de entrada de bajo nivel, ya validado y listo para SendInput.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum InputEvent {
    MoveTo { x: f64, y: f64 },
    LeftDown { x: f64, y: f64 },
    LeftUp,
    RightClick { x: f64, y: f64 },
    MiddleClick { x: f64, y: f64 },
    Wheel(i32),
    HWheel(i32),
    /// Ctrl + rueda (zoom)
    CtrlWheel(i32),
    Keys(Shortcut),
    Switcher(SwitcherKey),
}

impl InputEvent {
    /// Eventos que se descartan mientras los gestos ceden el control al mouse físico: todo menos
    /// `LeftUp` y cancelar el selector de ventanas (soltar nunca molesta). Zoom y atajos también:
    /// con el mouse en la mano, un Ctrl o un Ctrl+Tab inyectado altera lo que el usuario está haciendo.
    pub fn is_pointer(&self) -> bool {
        !matches!(self, InputEvent::LeftUp | InputEvent::Switcher(SwitcherKey::Cancel))
    }
}

#[derive(Debug, Default, PartialEq)]
pub struct Planned {
    pub events: Vec<InputEvent>,
    pub system: Vec<SystemAction>,
}

fn clamp01(v: f64) -> f64 {
    if v.is_nan() {
        0.5
    } else {
        v.clamp(0.0, 1.0)
    }
}

/// Convierte un lote de acciones en eventos:
///
/// * Movimientos consecutivos se agrupan en el último.
/// * Un movimiento pendiente se emite antes de cualquier botón o rueda: el orden se conserva.
/// * `LeftDown` y `RightClick` llevan su posición: reemplazan al movimiento pendiente.
/// * Pulsaciones duplicadas o liberaciones sin pulsación se descartan (`left_down` es el
///   estado real que este proceso mantiene en Windows).
/// * Ruedas consecutivas del mismo eje se suman.
/// * Multimedia y pantalla completa salen aparte, en orden.
pub fn plan_batch(actions: &[Action], left_down: &mut bool) -> Planned {
    let mut held = Held { left: *left_down, alt: false };
    let p = plan_batch_held(actions, &mut held);
    *left_down = held.left;
    p
}

/// Igual que `plan_batch`, con el estado de Alt del selector de ventanas:
///
/// * `switcherOpen` aprieta Alt solo si no está apretado y no hay un arrastre en curso.
/// * Pasos y cierre sin selector abierto se descartan (nunca se suelta un Alt que no apretamos).
pub fn plan_batch_held(actions: &[Action], held: &mut Held) -> Planned {
    let left_down = &mut held.left;
    let alt_down = &mut held.alt;
    let mut out: Vec<InputEvent> = Vec::with_capacity(actions.len().min(8));
    let mut system = Vec::new();
    let mut pending_move: Option<(f64, f64)> = None;

    let flush = |out: &mut Vec<InputEvent>, pending: &mut Option<(f64, f64)>| {
        if let Some((x, y)) = pending.take() {
            out.push(InputEvent::MoveTo { x, y });
        }
    };

    for action in actions {
        match *action {
            Action::Move { x, y } => {
                pending_move = Some((clamp01(x), clamp01(y)));
            }
            Action::LeftDown { x, y } => {
                if *left_down {
                    pending_move = Some((clamp01(x), clamp01(y)));
                    continue;
                }
                pending_move = None;
                out.push(InputEvent::LeftDown { x: clamp01(x), y: clamp01(y) });
                *left_down = true;
            }
            Action::LeftUp => {
                flush(&mut out, &mut pending_move);
                if *left_down {
                    out.push(InputEvent::LeftUp);
                    *left_down = false;
                }
            }
            Action::RightClick { x, y } => {
                if *left_down {
                    continue; // nunca mezclar clic derecho con un arrastre en curso
                }
                pending_move = None;
                out.push(InputEvent::RightClick { x: clamp01(x), y: clamp01(y) });
            }
            Action::MiddleClick { x, y } => {
                if *left_down {
                    continue;
                }
                pending_move = None;
                out.push(InputEvent::MiddleClick { x: clamp01(x), y: clamp01(y) });
            }
            Action::Scroll { delta } | Action::HScroll { delta } => {
                if delta == 0 {
                    continue;
                }
                flush(&mut out, &mut pending_move);
                let horizontal = matches!(action, Action::HScroll { .. });
                match (out.last_mut(), horizontal) {
                    (Some(InputEvent::Wheel(prev)), false) | (Some(InputEvent::HWheel(prev)), true) => {
                        *prev = prev.saturating_add(delta);
                    }
                    _ => out.push(if horizontal { InputEvent::HWheel(delta) } else { InputEvent::Wheel(delta) }),
                }
            }
            Action::Zoom { steps } => {
                if steps == 0 {
                    continue;
                }
                flush(&mut out, &mut pending_move);
                let delta = steps.saturating_mul(120);
                match out.last_mut() {
                    Some(InputEvent::CtrlWheel(prev)) => *prev = prev.saturating_add(delta),
                    _ => out.push(InputEvent::CtrlWheel(delta)),
                }
            }
            Action::Swipe { dir, target } => {
                flush(&mut out, &mut pending_move);
                out.push(InputEvent::Keys(Shortcut::for_swipe(dir, target)));
            }
            Action::MediaToggle => system.push(SystemAction::MediaToggle),
            Action::FullscreenToggle => system.push(SystemAction::FullscreenToggle),
            Action::Volume { steps } => {
                if steps == 0 {
                    continue;
                }
                // un salto del seguimiento no lleva el volumen al tope: como mucho 10 pasos por lote
                let steps = steps.clamp(-10, 10);
                match system.last_mut() {
                    Some(SystemAction::Volume(prev)) => *prev = (*prev + steps).clamp(-10, 10),
                    _ => system.push(SystemAction::Volume(steps)),
                }
            }
            Action::Hotkey { ctrl, alt, shift, win, vk } => {
                // con el selector abierto (Alt apretado) un atajo se mezclaría con Alt
                if *alt_down || !hotkey_vk_allowed(vk) {
                    continue;
                }
                let mods = [(ctrl, MOD_CTRL), (alt, MOD_ALT), (shift, MOD_SHIFT), (win, MOD_WIN)]
                    .iter()
                    .fold(0u8, |acc, &(on, bit)| if on { acc | bit } else { acc });
                flush(&mut out, &mut pending_move);
                out.push(InputEvent::Keys(Shortcut::Custom { mods, vk }));
            }
            Action::SwitcherOpen => {
                if *alt_down || *left_down {
                    continue;
                }
                flush(&mut out, &mut pending_move);
                out.push(InputEvent::Switcher(SwitcherKey::Open));
                *alt_down = true;
            }
            Action::SwitcherStep { dir } => {
                if *alt_down {
                    out.push(InputEvent::Switcher(match dir {
                        SwitcherDir::Next => SwitcherKey::Next,
                        SwitcherDir::Prev => SwitcherKey::Prev,
                    }));
                }
            }
            Action::SwitcherClose { accept } => {
                if *alt_down {
                    out.push(InputEvent::Switcher(if accept { SwitcherKey::Accept } else { SwitcherKey::Cancel }));
                    *alt_down = false;
                }
            }
        }
    }
    flush(&mut out, &mut pending_move);
    Planned { events: out, system }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Action::*;

    #[test]
    fn agrupa_movimientos_y_conserva_orden() {
        let mut down = false;
        let p = plan_batch(
            &[
                Move { x: 0.1, y: 0.1 },
                Move { x: 0.2, y: 0.2 },
                LeftDown { x: 0.25, y: 0.25 },
                Move { x: 0.3, y: 0.3 },
                Move { x: 0.4, y: 0.4 },
                LeftUp,
                Move { x: 0.5, y: 0.5 },
            ],
            &mut down,
        );
        assert_eq!(
            p.events,
            vec![
                InputEvent::LeftDown { x: 0.25, y: 0.25 },
                InputEvent::MoveTo { x: 0.4, y: 0.4 },
                InputEvent::LeftUp,
                InputEvent::MoveTo { x: 0.5, y: 0.5 },
            ]
        );
        assert!(!down);
    }

    #[test]
    fn descarta_pulsaciones_duplicadas_y_liberaciones_huerfanas() {
        let mut down = false;
        let p = plan_batch(&[LeftUp, LeftDown { x: 0.5, y: 0.5 }, LeftDown { x: 0.6, y: 0.6 }], &mut down);
        assert_eq!(p.events, vec![InputEvent::LeftDown { x: 0.5, y: 0.5 }, InputEvent::MoveTo { x: 0.6, y: 0.6 }]);
        assert!(down);
        let p2 = plan_batch(&[LeftDown { x: 0.6, y: 0.6 }, LeftUp, LeftUp], &mut down);
        assert_eq!(p2.events, vec![InputEvent::MoveTo { x: 0.6, y: 0.6 }, InputEvent::LeftUp]);
        assert!(!down);
    }

    #[test]
    fn suma_ruedas_por_eje_y_limita_coordenadas() {
        let mut down = false;
        let p = plan_batch(
            &[
                Scroll { delta: 40 },
                Scroll { delta: 0 },
                Scroll { delta: 40 },
                HScroll { delta: -30 },
                HScroll { delta: -30 },
                Move { x: 1.5, y: -2.0 },
            ],
            &mut down,
        );
        assert_eq!(
            p.events,
            vec![InputEvent::Wheel(80), InputEvent::HWheel(-60), InputEvent::MoveTo { x: 1.0, y: 0.0 }]
        );
    }

    #[test]
    fn clic_derecho_y_acciones_de_sistema() {
        let mut down = false;
        let p = plan_batch(
            &[Move { x: 0.2, y: 0.2 }, RightClick { x: 0.3, y: 0.3 }, MediaToggle, FullscreenToggle],
            &mut down,
        );
        assert_eq!(p.events, vec![InputEvent::RightClick { x: 0.3, y: 0.3 }]);
        assert_eq!(p.system, vec![SystemAction::MediaToggle, SystemAction::FullscreenToggle]);
        // durante un arrastre no hay clic derecho
        let mut down = true;
        assert!(plan_batch(&[RightClick { x: 0.3, y: 0.3 }], &mut down).events.is_empty());
    }

    #[test]
    fn deserializa_el_formato_del_motor() {
        let json = r#"[{"type":"move","x":0.5,"y":0.25},{"type":"leftDown","x":0.5,"y":0.25},
                       {"type":"leftUp"},{"type":"scroll","delta":-120},{"type":"hscroll","delta":60},
                       {"type":"rightClick","x":0.1,"y":0.2},{"type":"middleClick","x":0.3,"y":0.4},
                       {"type":"mediaToggle"},{"type":"fullscreenToggle"}]"#;
        let actions: Vec<Action> = serde_json::from_str(json).unwrap();
        assert_eq!(
            actions,
            vec![
                Move { x: 0.5, y: 0.25 },
                LeftDown { x: 0.5, y: 0.25 },
                LeftUp,
                Scroll { delta: -120 },
                HScroll { delta: 60 },
                RightClick { x: 0.1, y: 0.2 },
                MiddleClick { x: 0.3, y: 0.4 },
                MediaToggle,
                FullscreenToggle
            ]
        );
    }

    #[test]
    fn zoom_y_deslizar() {
        let mut down = false;
        let p = plan_batch(
            &[
                Move { x: 0.5, y: 0.5 },
                Zoom { steps: 1 },
                Zoom { steps: 2 },
                Zoom { steps: 0 },
                Swipe { dir: crate::SwipeDir::Right, target: crate::SwipeTarget::Tabs },
                Swipe { dir: crate::SwipeDir::Left, target: crate::SwipeTarget::History },
            ],
            &mut down,
        );
        assert_eq!(
            p.events,
            vec![
                InputEvent::MoveTo { x: 0.5, y: 0.5 },
                InputEvent::CtrlWheel(360),
                InputEvent::Keys(Shortcut::NextTab),
                InputEvent::Keys(Shortcut::Back),
            ]
        );
        // durante la cesión al mouse físico solo pasa LeftUp
        assert!(InputEvent::CtrlWheel(120).is_pointer());
        assert!(InputEvent::Keys(Shortcut::NextTab).is_pointer());
        assert!(!InputEvent::LeftUp.is_pointer());
    }

    #[test]
    fn selector_de_ventanas() {
        let mut held = Held::default();
        let p = plan_batch_held(
            &[
                SwitcherStep { dir: SwitcherDir::Next }, // sin abrir: se descarta
                SwitcherClose { accept: true },          // idem: nunca soltar un Alt ajeno
                SwitcherOpen,
                SwitcherOpen, // duplicado
                SwitcherStep { dir: SwitcherDir::Next },
                SwitcherStep { dir: SwitcherDir::Prev },
            ],
            &mut held,
        );
        assert_eq!(
            p.events,
            vec![
                InputEvent::Switcher(SwitcherKey::Open),
                InputEvent::Switcher(SwitcherKey::Next),
                InputEvent::Switcher(SwitcherKey::Prev),
            ]
        );
        assert!(held.alt);
        let p = plan_batch_held(&[SwitcherClose { accept: false }, SwitcherClose { accept: true }], &mut held);
        assert_eq!(p.events, vec![InputEvent::Switcher(SwitcherKey::Cancel)]);
        assert!(!held.alt);
        // con el botón apretado no se abre
        let mut held = Held { left: true, alt: false };
        assert!(plan_batch_held(&[SwitcherOpen], &mut held).events.is_empty());
        assert!(!held.alt);
        // cancelar pasa durante la cesión al mouse físico; elegir y abrir no
        assert!(!InputEvent::Switcher(SwitcherKey::Cancel).is_pointer());
        assert!(InputEvent::Switcher(SwitcherKey::Accept).is_pointer());
        assert!(InputEvent::Switcher(SwitcherKey::Open).is_pointer());
    }

    #[test]
    fn atajo_propio_valida_la_tecla_y_no_se_mezcla_con_alt() {
        let a: Vec<Action> =
            serde_json::from_str(r#"[{"type":"hotkey","ctrl":true,"alt":false,"shift":true,"win":false,"vk":83}]"#).unwrap();
        let mut held = Held::default();
        let p = plan_batch_held(&a, &mut held);
        assert_eq!(p.events, vec![InputEvent::Keys(Shortcut::Custom { mods: MOD_CTRL | MOD_SHIFT, vk: 0x53 })]);
        // un botón del mouse (VK_LBUTTON) o un modificador suelto (VK_SHIFT) no se aceptan
        for vk in [0x01, 0x10, 0x5B] {
            let a = [Hotkey { ctrl: false, alt: false, shift: false, win: false, vk }];
            assert!(plan_batch_held(&a, &mut Held::default()).events.is_empty());
        }
        // con el selector de ventanas abierto se descarta
        let mut held = Held { left: false, alt: true };
        assert!(plan_batch_held(&[Hotkey { ctrl: true, alt: false, shift: false, win: false, vk: 0x53 }], &mut held)
            .events
            .is_empty());
    }

    #[test]
    fn volumen_suma_pasos_y_limita() {
        let mut down = false;
        let p = plan_batch(
            &[Volume { steps: 2 }, Volume { steps: 0 }, Volume { steps: 1 }, MediaToggle, Volume { steps: -40 }],
            &mut down,
        );
        assert!(p.events.is_empty());
        assert_eq!(p.system, vec![SystemAction::Volume(3), SystemAction::MediaToggle, SystemAction::Volume(-10)]);
        let actions: Vec<Action> = serde_json::from_str(r#"[{"type":"volume","steps":-2}]"#).unwrap();
        assert_eq!(actions, vec![Volume { steps: -2 }]);
    }

    #[test]
    fn deserializa_el_selector_de_ventanas() {
        let json = r#"[{"type":"switcherOpen"},{"type":"switcherStep","dir":"next"},
                       {"type":"switcherStep","dir":"prev"},{"type":"switcherClose","accept":false}]"#;
        let actions: Vec<Action> = serde_json::from_str(json).unwrap();
        assert_eq!(
            actions,
            vec![
                SwitcherOpen,
                SwitcherStep { dir: SwitcherDir::Next },
                SwitcherStep { dir: SwitcherDir::Prev },
                SwitcherClose { accept: false }
            ]
        );
    }

    #[test]
    fn deserializa_zoom_y_deslizar() {
        let json = r#"[{"type":"zoom","steps":-2},{"type":"swipe","dir":"left","target":"desktops"}]"#;
        let actions: Vec<Action> = serde_json::from_str(json).unwrap();
        assert_eq!(
            actions,
            vec![Zoom { steps: -2 }, Swipe { dir: crate::SwipeDir::Left, target: crate::SwipeTarget::Desktops }]
        );
    }
}
