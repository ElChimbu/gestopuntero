// Teclas que puede disparar un gesto propio. Es la misma lista que acepta el ejecutor de Rust
// (`hotkey_vk_allowed` en input-exec): nunca botones del mouse ni modificadores sueltos.

import type { Hotkey } from "../engine/customPose";

export interface HotkeyKey {
  label: string;
  vk: number;
}

const letters: HotkeyKey[] = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].map((c) => ({ label: c, vk: c.charCodeAt(0) }));
const digits: HotkeyKey[] = [..."0123456789"].map((c) => ({ label: c, vk: c.charCodeAt(0) }));
const fkeys: HotkeyKey[] = Array.from({ length: 12 }, (_, i) => ({ label: `F${i + 1}`, vk: 0x70 + i }));

export const HOTKEY_KEYS: readonly HotkeyKey[] = [
  ...letters,
  ...digits,
  ...fkeys,
  { label: "Enter", vk: 0x0d },
  { label: "Esc", vk: 0x1b },
  { label: "Tab", vk: 0x09 },
  { label: "Espacio", vk: 0x20 },
  { label: "Retroceso", vk: 0x08 },
  { label: "Supr", vk: 0x2e },
  { label: "Insert", vk: 0x2d },
  { label: "Inicio", vk: 0x24 },
  { label: "Fin", vk: 0x23 },
  { label: "RePág", vk: 0x21 },
  { label: "AvPág", vk: 0x22 },
  { label: "←", vk: 0x25 },
  { label: "↑", vk: 0x26 },
  { label: "→", vk: 0x27 },
  { label: "↓", vk: 0x28 },
  { label: "Impr Pant", vk: 0x2c },
  { label: "Silenciar", vk: 0xad },
  { label: "Bajar volumen", vk: 0xae },
  { label: "Subir volumen", vk: 0xaf },
  { label: "Pista siguiente", vk: 0xb0 },
  { label: "Pista anterior", vk: 0xb1 },
  { label: "Detener", vk: 0xb2 },
  { label: "Reproducir / pausar", vk: 0xb3 },
];

/** Misma regla que `hotkey_vk_allowed` en Rust. */
export function hotkeyVkAllowed(vk: number): boolean {
  return (
    (vk >= 0x41 && vk <= 0x5a) ||
    (vk >= 0x30 && vk <= 0x39) ||
    (vk >= 0x70 && vk <= 0x7b) ||
    [0x08, 0x09, 0x0d, 0x1b, 0x20, 0x2c, 0x2d, 0x2e].includes(vk) ||
    (vk >= 0x21 && vk <= 0x28) ||
    (vk >= 0xad && vk <= 0xb3)
  );
}

/** «Ctrl + Mayús + S» */
export function hotkeyLabel(h: Hotkey): string {
  const parts: string[] = [];
  if (h.ctrl) parts.push("Ctrl");
  if (h.alt) parts.push("Alt");
  if (h.shift) parts.push("Mayús");
  if (h.win) parts.push("Win");
  parts.push(HOTKEY_KEYS.find((k) => k.vk === h.vk)?.label ?? `tecla ${h.vk}`);
  return parts.join(" + ");
}
