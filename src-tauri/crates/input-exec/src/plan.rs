use crate::{Action, SystemAction};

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
}

impl InputEvent {
    /// Eventos que posicionan o presionan (se descartan si el usuario usa el mouse físico).
    pub fn is_pointer(&self) -> bool {
        !matches!(self, InputEvent::LeftUp)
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
            Action::MediaToggle => system.push(SystemAction::MediaToggle),
            Action::FullscreenToggle => system.push(SystemAction::FullscreenToggle),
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
}
