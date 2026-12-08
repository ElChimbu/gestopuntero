import { describe, expect, it } from "vitest";
import { KeyboardState, LAYOUT, SHIFT_LOCK_MS, type KeyDef } from "../layout";

const ch = (value: string): KeyDef => ({ kind: "char", value });
const SHIFT: KeyDef = { kind: "shift" };
const ACCENT: KeyDef = { kind: "accent" };

function typeAll(s: KeyboardState, keys: KeyDef[], t0 = 0): string {
  let out = "";
  keys.forEach((k, i) => (out += s.press(k, t0 + i * 1000).text ?? ""));
  return out;
}

describe("teclado en pantalla", () => {
  it("cada fila ocupa el mismo ancho (las teclas quedan alineadas) y tiene ñ", () => {
    for (const rows of Object.values(LAYOUT)) {
      const widths = rows.map((r) => r.reduce((s, k) => s + (k.w ?? 1), 0));
      for (const w of widths) expect(w).toBe(widths[0]);
    }
    expect(LAYOUT.letters.flat().some((k) => k.kind === "char" && k.value === "ñ")).toBe(true);
  });

  it("Mayús vale para una letra; dos toques seguidos la bloquean", () => {
    const s = new KeyboardState();
    expect(typeAll(s, [SHIFT, ch("h"), ch("o")])).toBe("Ho");
    s.press(SHIFT, 10_000);
    s.press(SHIFT, 10_000 + SHIFT_LOCK_MS / 2);
    expect(s.shift).toBe("lock");
    expect(typeAll(s, [ch("o"), ch("k")], 20_000)).toBe("OK");
    s.press(SHIFT, 30_000);
    expect(s.shift).toBe("off");
  });

  it("la tilde se pone en la próxima vocal; en una consonante no queda colgada", () => {
    const s = new KeyboardState();
    expect(typeAll(s, [ch("c"), ch("a"), ch("m"), ch("i"), ch("o"), ch("n")])).toBe("camion");
    const t = new KeyboardState();
    expect(typeAll(t, [ch("c"), ch("a"), ch("m"), ch("i"), ACCENT, ch("o"), ch("n")])).toBe("camión");
    expect(typeAll(t, [ACCENT, ch("n"), ch("o")])).toBe("no");
    expect(typeAll(t, [SHIFT, ACCENT, ch("a")])).toBe("Á");
  });

  it("las teclas de edición y el cambio de capa no escriben texto", () => {
    const s = new KeyboardState();
    expect(s.press({ kind: "edit", edit: "backspace", label: "⌫" }, 0)).toEqual({ edit: "backspace" });
    expect(s.press({ kind: "layer", to: "symbols", label: "123" }, 0)).toEqual({ redraw: true });
    expect(s.layer).toBe("symbols");
    expect(s.press({ kind: "space" }, 0).text).toBe(" ");
  });
});
