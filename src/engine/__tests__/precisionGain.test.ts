import { describe, expect, it } from "vitest";
import { PRECISION, speedGain } from "../filters";
import { GestureEngine } from "../gestureEngine";
import { rectFromCorners } from "../features";
import type { EngineConfig, Vec2 } from "../types";
import { synthHand } from "./synthHand";

const FRAME_MS = 70; // 14 fps, la PC objetivo

class Harness {
  t = 1000;
  cursor: Vec2 | null = null;
  readonly engine: GestureEngine;

  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine({ smoothing: 0, ...cfg }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.engine.setEnabled(true);
  }

  /** mano apuntando en (x, y) de la imagen sin espejar */
  at(x: number, y: number, n = 1): Vec2 {
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      this.cursor = this.engine.update(synthHand({ x, y }), this.t).cursor;
    }
    return this.cursor!;
  }

  /** recorre de `from` a `to` en `ms` milisegundos y deja la mano quieta al final */
  sweep(from: number, to: number, ms: number, y = 0.5): Vec2 {
    const steps = Math.max(1, Math.round(ms / FRAME_MS));
    for (let i = 1; i <= steps; i++) this.at(from + ((to - from) * i) / steps, y);
    return this.at(to, y, 15);
  }
}

describe("ganancia según la velocidad", () => {
  it("es mínima con la mano lenta, 1 con la rápida y crece en el medio", () => {
    expect(speedGain(0)).toBe(PRECISION.minGain);
    expect(speedGain(PRECISION.slow)).toBe(PRECISION.minGain);
    expect(speedGain(PRECISION.fast)).toBe(1);
    expect(speedGain(5)).toBe(1);
    const mid = speedGain((PRECISION.slow + PRECISION.fast) / 2);
    expect(mid).toBeGreaterThan(PRECISION.minGain);
    expect(mid).toBeLessThan(1);
  });
});

describe("precisión al mover lento", () => {
  // La mano recorre 0,02 de la imagen: con el área calibrada de 0,4 son 0,05 de pantalla.
  const SMALL = 0.02;

  it("un movimiento lento mueve el cursor menos que la mano", () => {
    const off = new Harness();
    const on = new Harness({ precisionGain: true });
    const a0 = off.at(0.5, 0.5, 15).x;
    const b0 = on.at(0.5, 0.5, 15).x;
    const a = Math.abs(off.sweep(0.5, 0.5 + SMALL, 2500).x - a0);
    const b = Math.abs(on.sweep(0.5, 0.5 + SMALL, 2500).x - b0);
    expect(a).toBeGreaterThan(0.03);
    expect(b).toBeLessThan(a * 0.6);
    expect(b).toBeGreaterThan(a * 0.3);
  });

  it("un movimiento rápido vuelve a la correspondencia de siempre entre mano y pantalla", () => {
    const off = new Harness();
    const on = new Harness({ precisionGain: true });
    off.at(0.5, 0.5, 15);
    on.at(0.5, 0.5, 15);
    off.sweep(0.5, 0.5 + SMALL, 2500);
    on.sweep(0.5, 0.5 + SMALL, 2500);
    // ida y vuelta rápida a otro lugar
    const a = off.sweep(0.5 + SMALL, 0.35, 280);
    const b = on.sweep(0.5 + SMALL, 0.35, 280);
    expect(Math.abs(b.x - a.x)).toBeLessThan(0.01);
  });

  it("apagada, el cursor sigue a la mano como siempre", () => {
    const h = new Harness();
    const ref = new Harness({ precisionGain: false });
    h.at(0.5, 0.5, 15);
    ref.at(0.5, 0.5, 15);
    expect(h.sweep(0.5, 0.52, 2500)).toEqual(ref.sweep(0.5, 0.52, 2500));
  });

  it("el desfase acumulado tiene tope: un recorrido lento largo no deja la pantalla fuera de alcance", () => {
    const on = new Harness({ precisionGain: true });
    on.at(0.4, 0.5, 15);
    // 0,3 de imagen en 20 s: lentísimo pero largo
    const end = on.sweep(0.4, 0.62, 20000);
    const off = new Harness();
    off.at(0.4, 0.5, 15);
    const ref = off.sweep(0.4, 0.62, 20000);
    expect(Math.abs(end.x - ref.x)).toBeLessThanOrEqual(PRECISION.maxOffset + 1e-6);
  });

  it("también afina un arrastre lento y el botón se suelta igual", () => {
    const on = new Harness({ precisionGain: true, clickMode: "pinch" });
    on.at(0.5, 0.5, 15);
    let down = false;
    let up = false;
    const step = (x: number, pinch: number) => {
      on.t += FRAME_MS;
      const out = on.engine.update(synthHand({ x, y: 0.5, pinch }), on.t);
      down ||= out.actions.some((a) => a.type === "leftDown");
      up ||= out.actions.some((a) => a.type === "leftUp");
      return out.cursor!;
    };
    for (let i = 0; i < 6; i++) step(0.5, 0.1);
    const start = step(0.5, 0.1).x;
    // arrastre rápido para pasar el margen y después lento
    for (let i = 1; i <= 3; i++) step(0.5 + 0.02 * i, 0.1);
    const mid = step(0.56, 0.1).x;
    for (let i = 1; i <= 30; i++) step(0.56 + (0.02 * i) / 30, 0.1);
    const end = step(0.58, 0.1).x;
    expect(down).toBe(true);
    expect(Math.abs(mid - start)).toBeGreaterThan(0.05);
    // 0,02 de imagen = 0,05 de pantalla a mano llena; lento recorre bastante menos
    expect(Math.abs(end - mid)).toBeLessThan(0.035);
    for (let i = 0; i < 4; i++) step(0.58, 1.2);
    expect(up).toBe(true);
    expect(on.engine.isButtonDown).toBe(false);
  });
});
