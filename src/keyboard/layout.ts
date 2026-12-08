// Teclado en pantalla: distribución y estado (capas, Mayús, tilde). Puro, sin DOM, para probarlo.

export type EditKey = "backspace" | "wordBackspace" | "enter" | "tab" | "left" | "right";
export type Layer = "letters" | "symbols";

export type KeyDef =
  | { kind: "char"; value: string; w?: number }
  | { kind: "space"; w?: number }
  | { kind: "edit"; edit: EditKey; label: string; w?: number }
  | { kind: "shift"; w?: number }
  | { kind: "accent"; w?: number }
  | { kind: "layer"; to: Layer; label: string; w?: number };

const chars = (s: string): KeyDef[] => [...s].map((value) => ({ kind: "char", value }));
const BACK: KeyDef = { kind: "edit", edit: "backspace", label: "⌫", w: 1.5 };
const ENTER: KeyDef = { kind: "edit", edit: "enter", label: "⏎", w: 1.5 };
const LEFT: KeyDef = { kind: "edit", edit: "left", label: "←" };
const RIGHT: KeyDef = { kind: "edit", edit: "right", label: "→" };

export const LAYOUT: Record<Layer, KeyDef[][]> = {
  letters: [
    [...chars("qwertyuiop"), BACK],
    [...chars("asdfghjklñ"), ENTER],
    [{ kind: "shift", w: 1.5 }, ...chars("zxcvbnm,."), { kind: "accent" }],
    [{ kind: "layer", to: "symbols", label: "123", w: 1.5 }, ...chars("¿?"), { kind: "space", w: 6 }, LEFT, RIGHT],
  ],
  symbols: [
    [...chars("1234567890"), BACK],
    [...chars("@#$%&-+()/"), ENTER],
    [...chars("¡!\"':;_=*€"), { kind: "edit", edit: "tab", label: "⇥", w: 1.5 }],
    [{ kind: "layer", to: "letters", label: "abc", w: 1.5 }, ...chars("<>"), { kind: "space", w: 6 }, LEFT, RIGHT],
  ],
};

const ACCENTED: Record<string, string> = { a: "á", e: "é", i: "í", o: "ó", u: "ú", A: "Á", E: "É", I: "Í", O: "Ó", U: "Ú" };

/** dos toques de Mayús en este tiempo: bloq mayús */
export const SHIFT_LOCK_MS = 600;

export type Shift = "off" | "once" | "lock";

export interface PressResult {
  /** texto a escribir */
  text?: string;
  /** tecla de edición */
  edit?: EditKey;
  /** cambió algo que se ve (capa, Mayús, tilde): hay que volver a dibujar */
  redraw?: boolean;
}

export class KeyboardState {
  layer: Layer = "letters";
  shift: Shift = "off";
  /** la próxima vocal lleva tilde */
  accent = false;
  private shiftAt = -Infinity;

  /** Etiqueta visible de una tecla de letra según Mayús y la tilde pendiente. */
  label(value: string): string {
    const v = this.shift === "off" ? value : value.toUpperCase();
    return this.accent && ACCENTED[v] ? ACCENTED[v] : v;
  }

  press(k: KeyDef, t: number): PressResult {
    switch (k.kind) {
      case "char": {
        const text = this.label(k.value);
        const redraw = this.accent || this.shift === "once";
        if (ACCENTED[k.value.toLowerCase()] || this.accent) this.accent = false;
        if (this.shift === "once") this.shift = "off";
        return { text, redraw };
      }
      case "space": {
        // la tilde pendiente se escribe sola (para poner «´» suelto)
        const text = this.accent ? "´ " : " ";
        const redraw = this.accent;
        this.accent = false;
        return { text, redraw };
      }
      case "edit":
        return { edit: k.edit };
      case "shift": {
        if (this.shift === "once" && t - this.shiftAt <= SHIFT_LOCK_MS) this.shift = "lock";
        else this.shift = this.shift === "off" ? "once" : "off";
        this.shiftAt = t;
        return { redraw: true };
      }
      case "accent":
        this.accent = !this.accent;
        return { redraw: true };
      case "layer":
        this.layer = k.to;
        this.accent = false;
        return { redraw: true };
    }
  }
}
