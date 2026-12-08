//! Inyección real con `SendInput` (Win32).

use std::mem::size_of;

use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP,
    VK_BROWSER_BACK, VK_BROWSER_FORWARD, VK_CONTROL, VK_ESCAPE, VK_LEFT, VK_LWIN, VK_MENU, VK_RIGHT, VK_SHIFT, VK_TAB, MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN,
    MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN, MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_WHEEL, MOUSEINPUT,
};

use crate::{InputEvent, Injector, Shortcut, SwitcherKey};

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

fn key(vk: u16, up: bool) -> INPUT {
    // Las flechas y la tecla Windows son teclas extendidas.
    let ext = matches!(vk, VK_LEFT | VK_RIGHT | VK_LWIN | VK_BROWSER_BACK | VK_BROWSER_FORWARD);
    let flags = if up { KEYEVENTF_KEYUP } else { 0 } | if ext { KEYEVENTF_EXTENDEDKEY } else { 0 };
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: vk, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    }
}

/// Pulsa los modificadores, la tecla y suelta todo en orden inverso.
fn chord(inputs: &mut Vec<INPUT>, mods: &[u16], vk: u16) {
    for &m in mods {
        inputs.push(key(m, false));
    }
    inputs.push(key(vk, false));
    inputs.push(key(vk, true));
    for &m in mods.iter().rev() {
        inputs.push(key(m, true));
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
                InputEvent::CtrlWheel(delta) => {
                    inputs.push(key(VK_CONTROL, false));
                    inputs.push(mouse(0, 0, delta, MOUSEEVENTF_WHEEL));
                    inputs.push(key(VK_CONTROL, true));
                }
                InputEvent::Keys(s) => match s {
                    Shortcut::NextTab => chord(&mut inputs, &[VK_CONTROL], VK_TAB),
                    Shortcut::PrevTab => chord(&mut inputs, &[VK_CONTROL, VK_SHIFT], VK_TAB),
                    Shortcut::NextDesktop => chord(&mut inputs, &[VK_CONTROL, VK_LWIN], VK_RIGHT),
                    Shortcut::PrevDesktop => chord(&mut inputs, &[VK_CONTROL, VK_LWIN], VK_LEFT),
                    Shortcut::Back => chord(&mut inputs, &[], VK_BROWSER_BACK),
                    Shortcut::Forward => chord(&mut inputs, &[], VK_BROWSER_FORWARD),
                },
                // Alt queda apretado entre Open y Accept/Cancel (el ejecutor lleva la cuenta).
                InputEvent::Switcher(k) => match k {
                    SwitcherKey::Open => {
                        inputs.push(key(VK_MENU, false));
                        chord(&mut inputs, &[], VK_TAB);
                    }
                    SwitcherKey::Next => chord(&mut inputs, &[], VK_TAB),
                    SwitcherKey::Prev => chord(&mut inputs, &[VK_SHIFT], VK_TAB),
                    SwitcherKey::Accept => inputs.push(key(VK_MENU, true)),
                    SwitcherKey::Cancel => {
                        chord(&mut inputs, &[], VK_ESCAPE);
                        inputs.push(key(VK_MENU, true));
                    }
                },
            }
        }
        // Una sola llamada: Windows inserta la secuencia completa sin intercalar otra entrada.
        let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
        if sent as usize == inputs.len() {
            Ok(())
        } else {
            // Si se cortó en medio de un atajo, un modificador puede haber quedado apretado.
            let has_keys = events
                .iter()
                .any(|e| matches!(e, InputEvent::Keys(_) | InputEvent::CtrlWheel(_) | InputEvent::Switcher(_)));
            if has_keys {
                // Alt también: si el selector quedó a medias, soltarlo elige la ventana marcada,
                // que es mejor que dejar Alt trabado.
                let ups = [key(VK_CONTROL, true), key(VK_SHIFT, true), key(VK_LWIN, true), key(VK_MENU, true)];
                unsafe { SendInput(ups.len() as u32, ups.as_ptr(), size_of::<INPUT>() as i32) };
            }
            Err(format!(
                "SendInput insertó {sent} de {} eventos (¿ventana con privilegios de administrador?)",
                inputs.len()
            ))
        }
    }
}
