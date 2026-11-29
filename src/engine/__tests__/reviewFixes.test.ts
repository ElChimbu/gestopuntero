import { describe, expect, it } from "vitest";
import { GestureEngine } from "../gestureEngine";
import { computeFeatures, rectFromCorners, type HandFeatures } from "../features";
import { TwoHandGestures } from "../twoHands";
import type { Action, EngineConfig, Vec2 } from "../types";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME_MS = 33;
const of = (a: Action[], type: Action["type"]) => a.filter((x) => x.type === type);
const feat = (o: SynthOptions): HandFeatures => computeFeatures(synthHand(o), 0.2)!;

class Harness {
  t = 1000;
  readonly engine: GestureEngine;
  readonly log: Action[] = [];
  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine(cfg, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.engine.setEnabled(true);
  }
  hand(o: SynthOptions, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      out.push(...this.engine.update(synthHand(o), this.t).actions);
    }
    this.log.push(...out);
    return out;
  }
  move(x0: number, x1: number, frames: number, extra: Partial<SynthOptions> = {}): Action[] {
    const out: Action[] = [];
    for (let i = 1; i <= frames; i++) out.push(...this.hand({ x: x0 + ((x1 - x0) * i) / frames, y: 0.5, ...extra }));
    return out;
  }
  cursor(): Vec2 {
    return this.engine.update(null, this.t).cursor!;
  }
}

/** Lo que hace el worker por cuadro: dos manos primero y, si están ocupadas, el puntero espera. */
class Worker {
  t = 1000;
  readonly engine = new GestureEngine({}, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
  readonly two = new TwoHandGestures();
  readonly log: Action[] = [];
  constructor() {
    this.engine.setEnabled(true);
  }
  step(control: SynthOptions, other: SynthOptions | null, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      const c = feat(control);
      const hands = other ? [c, feat(other)] : [c];
      const r = this.two.update(hands, this.t, this.engine.lastSnapAt, this.engine.scrollActive);
      if (r.busy) this.engine.suspend(this.t + 150);
      out.push(...this.engine.updateFeatures(c, this.t).actions);
      if (!this.engine.isButtonDown) out.push(...r.actions);
    }
    this.log.push(...out);
    return out;
  }
}

const sameLayout = () => ({ monitors: [{ x: 0, y: 0, w: 1, h: 1 }], primary: 0, aspect: 16 / 9 });

describe("reenviar la misma configuración (cambio de app al frente)", () => {
  it("durante una pinza no cambia el estado ni convierte el clic en arrastre", () => {
    const h = new Harness();
    h.hand({ x: 0.5, y: 0.5, pinch: 1.2 }, 12);
    for (const p of [0.9, 0.6, 0.3, 0.15, 0.15, 0.15]) h.hand({ x: 0.5, y: 0.5, pinch: p });
    expect(h.engine.currentState).toBe("pinching");
    h.engine.setConfig({ layout: sameLayout(), monitorMode: "all", smoothing: 0.55 });
    const held = h.hand({ x: 0.5, y: 0.5, pinch: 0.15 }, 10);
    expect(h.engine.currentState).toBe("pinching");
    expect(of(held, "move")).toHaveLength(0);
    for (const p of [0.5, 0.9, 1.2, 1.2]) h.hand({ x: 0.5, y: 0.5, pinch: p });
    expect(of(h.log, "leftDown")).toHaveLength(1);
    expect(of(h.log, "leftUp")).toHaveLength(1);
  });

  it("durante un arrastre el cursor no salta", () => {
    const h = new Harness();
    h.hand({ x: 0.5, y: 0.5, pinch: 1.2 }, 12);
    for (const p of [0.9, 0.6, 0.3, 0.15, 0.15, 0.15]) h.hand({ x: 0.5, y: 0.5, pinch: p });
    h.move(0.5, 0.42, 10, { pinch: 0.15 });
    expect(h.engine.currentState).toBe("dragging");
    const before = h.cursor();
    h.hand({ x: 0.412, y: 0.5, pinch: 0.15 });
    const step = Math.abs(h.cursor().x - before.x);
    const prev = h.cursor();
    h.engine.setConfig({ layout: sameLayout(), monitorMode: "all" });
    h.hand({ x: 0.404, y: 0.5, pinch: 0.15 });
    const after = Math.abs(h.cursor().x - prev.x);
    expect(h.engine.currentState).toBe("dragging");
    expect(Math.abs(after - step)).toBeLessThan(0.004);
    expect(of(h.log, "leftUp")).toHaveLength(0);
  });

  it("un layout distinto de verdad sí reinicia el filtro (cursor en el monitor nuevo)", () => {
    const h = new Harness();
    h.hand({ x: 0.5, y: 0.5 }, 20);
    const two = { monitors: [{ x: 0, y: 0, w: 0.5, h: 1 }, { x: 0.5, y: 0, w: 0.5, h: 1 }], primary: 0, aspect: 32 / 9 };
    h.engine.setConfig({ layout: two, monitorMode: "primary" });
    h.hand({ x: 0.5, y: 0.5 }, 3);
    expect(h.cursor().x).toBeLessThanOrEqual(0.5);
  });
});

describe("clic por permanencia tras otro gesto", () => {
  it("después de un scroll con el puño, quieto no hace clic hasta moverse y volver a quedarse quieto", () => {
    const h = new Harness({ dwellClick: true, dwellMs: 800 });
    h.hand({ x: 0.6, y: 0.5 }, 10);
    h.move(0.6, 0.5, 8); // la permanencia queda armada
    h.hand({ x: 0.5, y: 0.5, pose: "fist" }, 6);
    expect(h.engine.currentState).toBe("scrolling");
    for (let i = 1; i <= 10; i++) h.hand({ x: 0.5, y: 0.5 - i * 0.01, pose: "fist" });
    expect(of(h.log, "scroll").length).toBeGreaterThan(0);
    h.hand({ x: 0.5, y: 0.4 }, 60); // abre la mano y queda quieta ~2 s
    expect(of(h.log, "leftDown")).toHaveLength(0);
    h.move(0.5, 0.42, 8, { y: 0.4 });
    h.hand({ x: 0.42, y: 0.4 }, 35);
    expect(of(h.log, "leftDown")).toHaveLength(1);
  });

  it("después de un gesto de dos manos (puntero suspendido), quieto no hace clic", () => {
    const h = new Harness({ dwellClick: true, dwellMs: 800 });
    h.hand({ x: 0.6, y: 0.5 }, 10);
    h.move(0.6, 0.5, 8);
    for (let i = 0; i < 30; i++) {
      h.engine.suspend(h.t + 150);
      h.hand({ x: 0.5, y: 0.5 });
    }
    h.hand({ x: 0.5, y: 0.5 }, 60);
    expect(of(h.log, "leftDown")).toHaveLength(0);
  });

  it("después de deslizar con dos dedos, quieto no hace clic", () => {
    const V = { pose: "point", curls: { middle: 0 } } as const;
    const h = new Harness({ dwellClick: true, dwellMs: 800, swipe: true });
    h.hand({ x: 0.6, y: 0.5 }, 12);
    h.move(0.6, 0.5, 8); // la permanencia queda armada
    h.hand({ x: 0.5, y: 0.5, ...V }, 3);
    h.move(0.5, 0.3, 6, V);
    expect(of(h.log, "swipe")).toHaveLength(1);
    h.hand({ x: 0.3, y: 0.5, ...V }, 20); // con la pose puesta, quieto
    h.hand({ x: 0.3, y: 0.5 }, 60);
    expect(of(h.log, "leftDown")).toHaveLength(0);
  });
});

describe("zoom: tope por cuadro", () => {
  it("un salto enorme de distancia manda a lo sumo 2 pasos por cuadro, sin perder el total", () => {
    const g = new TwoHandGestures();
    let t = 1000;
    const fists = (gap: number) => [
      feat({ x: 0.5 - gap / 2, y: 0.5, pose: "fist", hand: "Left" }),
      feat({ x: 0.5 + gap / 2, y: 0.5, pose: "fist", hand: "Right" }),
    ];
    for (let i = 0; i < 8; i++) g.update(fists(0.12), (t += FRAME_MS));
    expect(g.zooming()).toBe(true);
    const first = of(g.update(fists(0.8), (t += FRAME_MS)).actions, "zoom") as { steps: number }[];
    expect(first).toEqual([{ type: "zoom", steps: 2 }]);
    let total = 2;
    for (let i = 0; i < 30; i++) {
      for (const a of of(g.update(fists(0.8), (t += FRAME_MS)).actions, "zoom") as { steps: number }[]) {
        expect(Math.abs(a.steps)).toBeLessThanOrEqual(2);
        total += a.steps;
      }
    }
    expect(total).toBe(g.zoomSteps);
    expect(total).toBeGreaterThan(10); // lo pendiente se recupera en los cuadros siguientes
  });
});

describe("zoom: no se arma desde un puño que ya estaba", () => {
  it("scroll en curso + aparece un puño quieto de la otra mano → sigue el scroll, sin zoom", () => {
    const w = new Worker();
    w.step({ x: 0.6, y: 0.5 }, null, 12);
    w.step({ x: 0.6, y: 0.5, pose: "fist" }, null, 6);
    for (let i = 1; i <= 6; i++) w.step({ x: 0.6, y: 0.5 - i * 0.01, pose: "fist" }, null);
    expect(w.engine.scrollActive).toBe(true);
    const out: Action[] = [];
    for (let i = 7; i <= 25; i++) {
      out.push(...w.step({ x: 0.6, y: 0.5 - i * 0.01, pose: "fist" }, { x: 0.25, y: 0.5, pose: "fist", hand: "Left" }));
    }
    expect(w.engine.currentState).toBe("scrolling");
    expect(of(out, "scroll").length).toBeGreaterThan(3);
    expect(of(out, "zoom")).toHaveLength(0);
    expect(w.two.zooming()).toBe(false);
  });

  it("un puño en reposo de la otra mano no convierte en zoom el puño nuevo de la que controla", () => {
    const w = new Worker();
    const rest = { x: 0.25, y: 0.5, pose: "fist", hand: "Left" } as const;
    w.step({ x: 0.6, y: 0.5 }, rest, 30); // la otra mano en puño, quieta, ~1 s
    w.step({ x: 0.6, y: 0.5, pose: "fist" }, rest, 6);
    for (let i = 1; i <= 15; i++) w.step({ x: 0.6 + i * 0.01, y: 0.5 - i * 0.01, pose: "fist" }, rest);
    expect(of(w.log, "zoom")).toHaveLength(0);
    expect(w.two.zooming()).toBe(false);
  });

  it("los dos puños cerrados casi juntos (≤ 300 ms) siguen haciendo zoom", () => {
    const w = new Worker();
    w.step({ x: 0.6, y: 0.5 }, { x: 0.4, y: 0.5, hand: "Left" }, 12);
    w.step({ x: 0.6, y: 0.5, pose: "fist" }, { x: 0.4, y: 0.5, hand: "Left" }, 5); // ~165 ms antes
    w.step({ x: 0.6, y: 0.5, pose: "fist" }, { x: 0.4, y: 0.5, pose: "fist", hand: "Left" }, 8);
    expect(w.two.zooming()).toBe(true);
    for (let i = 1; i <= 12; i++) {
      w.step({ x: 0.6 + i * 0.01, y: 0.5, pose: "fist" }, { x: 0.4 - i * 0.01, y: 0.5, pose: "fist", hand: "Left" });
    }
    expect(of(w.log, "zoom").length).toBeGreaterThan(0);
    expect(of(w.log, "scroll")).toHaveLength(0);
  });

  it("el segundo puño medio segundo después no arma el zoom", () => {
    const g = new TwoHandGestures();
    let t = 1000;
    const a = (pose: "fist" | "point") => feat({ x: 0.6, y: 0.5, pose });
    const b = (pose: "fist" | "point") => feat({ x: 0.4, y: 0.5, pose, hand: "Left" });
    for (let i = 0; i < 16; i++) g.update([a("fist"), b("point")], (t += FRAME_MS));
    let busy = false;
    for (let i = 0; i < 10; i++) busy = g.update([a("fist"), b("fist")], (t += FRAME_MS)).busy || busy;
    expect(g.zooming()).toBe(false);
    expect(busy).toBe(false);
  });

  it("al terminar el zoom, abrir el puño no hace clic ni scroll hasta pasar por mano neutra", () => {
    const h = new Harness();
    h.hand({ x: 0.5, y: 0.5 }, 12);
    for (let i = 0; i < 20; i++) {
      h.engine.suspend(h.t + 150);
      h.hand({ x: 0.5, y: 0.5, pose: "fist" });
    }
    // fin del zoom: el puño sigue cerrado un rato y después se abre pasando cerca de una pinza
    h.hand({ x: 0.5, y: 0.45, pose: "fist" }, 10);
    for (let i = 1; i <= 10; i++) h.hand({ x: 0.5, y: 0.45 - i * 0.01, pose: "fist" });
    for (const p of [0.3, 0.2, 0.2, 0.2, 0.25]) h.hand({ x: 0.5, y: 0.35, pinch: p });
    expect(of(h.log, "scroll")).toHaveLength(0);
    expect(of(h.log, "leftDown")).toHaveLength(0);
    // con la mano neutra, la pinza vuelve a funcionar
    h.hand({ x: 0.5, y: 0.35, pinch: 1.2 }, 12);
    for (const p of [0.9, 0.6, 0.3, 0.15, 0.15, 0.15]) h.hand({ x: 0.5, y: 0.35, pinch: p });
    expect(of(h.log, "leftDown")).toHaveLength(1);
  });

  it("reiniciar (pausa y reactivar) olvida el puño que se veía antes", () => {
    const g = new TwoHandGestures();
    let t = 1000;
    const a = (pose: "fist" | "point") => feat({ x: 0.6, y: 0.5, pose });
    const b = (pose: "fist" | "point") => feat({ x: 0.4, y: 0.5, pose, hand: "Left" });
    for (let i = 0; i < 10; i++) g.update([a("fist"), b("point")], (t += FRAME_MS)); // puño a la vista
    g.reset(); // pausa: el worker deja de llamar a update y al reactivar reinicia
    t += 2000;
    for (let i = 0; i < 8; i++) g.update([a("fist"), b("fist")], (t += FRAME_MS)); // los dos a la vez
    expect(g.zooming()).toBe(true);
  });

  it("un cuadro sin el par durante la espera inicial no bloquea el zoom", () => {
    const g = new TwoHandGestures();
    let t = 1000;
    const a = (pose: "fist" | "point") => feat({ x: 0.6, y: 0.5, pose });
    const b = (pose: "fist" | "point") => feat({ x: 0.4, y: 0.5, pose, hand: "Left" });
    for (let i = 0; i < 8; i++) g.update([a("fist"), b("point")], (t += FRAME_MS)); // ~260 ms antes
    for (let i = 0; i < 2; i++) g.update([a("fist"), b("fist")], (t += FRAME_MS)); // se forma el par
    expect(g.update([a("fist")], (t += FRAME_MS)).busy).toBe(true); // la detección pierde una mano
    for (let i = 0; i < 6; i++) g.update([a("fist"), b("fist")], (t += FRAME_MS));
    expect(g.zooming()).toBe(true);
  });
});
