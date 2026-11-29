//! Inyección real con `SendInput` (Win32).

use std::mem::size_of;

use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_MOUSE, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_WHEEL, MOUSEINPUT,
};

use crate::{InputEvent, Injector};

/// Inyector de Windows. Coordenadas absolutas 0..65535 sobre el ESCRITORIO VIRTUAL
/// (`MOUSEEVENTF_VIRTUALDESK`): cubre todos los monitores, independiente del escalado DPI.
pub struct SendInputInjector;

fn abs_coord(v: f64) -> i32 {
    (v.clamp(0.0, 1.0) * 65535.0).round() as i32
}

fn mouse(dx: i32, dy: i32, data: i32, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, mouseData: data as _, dwFlags: flags, time: 0, dwExtraInfo: 0 },
        },
    }
}

const MOVE_ABS: u32 = MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK;

impl Injector for SendInputInjector {
    fn inject(&mut self, events: &[InputEvent]) -> Result<(), String> {
        if events.is_empty() {
            return Ok(());
        }
        let mut inputs: Vec<INPUT> = Vec::with_capacity(events.len() + 1);
        for e in events {
            match *e {
                InputEvent::MoveTo { x, y } => inputs.push(mouse(abs_coord(x), abs_coord(y), 0, MOVE_ABS)),
                InputEvent::LeftDown { x, y } => {
                    inputs.push(mouse(abs_coord(x), abs_coord(y), 0, MOVE_ABS | MOUSEEVENTF_LEFTDOWN))
                }
                InputEvent::LeftUp => inputs.push(mouse(0, 0, 0, MOUSEEVENTF_LEFTUP)),
                InputEvent::RightClick { x, y } => {
                    inputs.push(mouse(abs_coord(x), abs_coord(y), 0, MOVE_ABS | MOUSEEVENTF_RIGHTDOWN));
                    inputs.push(mouse(0, 0, 0, MOUSEEVENTF_RIGHTUP));
                }
                InputEvent::MiddleClick { x, y } => {
                    inputs.push(mouse(abs_coord(x), abs_coord(y), 0, MOVE_ABS | MOUSEEVENTF_MIDDLEDOWN));
                    inputs.push(mouse(0, 0, 0, MOUSEEVENTF_MIDDLEUP));
                }
                InputEvent::Wheel(delta) => inputs.push(mouse(0, 0, delta, MOUSEEVENTF_WHEEL)),
                InputEvent::HWheel(delta) => inputs.push(mouse(0, 0, delta, MOUSEEVENTF_HWHEEL)),
            }
        }
        // Una sola llamada: Windows inserta la secuencia completa sin intercalar otra entrada.
        let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
        if sent as usize == inputs.len() {
            Ok(())
        } else {
            Err(format!(
                "SendInput insertó {sent} de {} eventos (¿ventana con privilegios de administrador?)",
                inputs.len()
            ))
        }
    }
}
