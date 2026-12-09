import { describe, expect, it } from "vitest";
import { GestureEngine } from "../gestureEngine";
import { computeFeatures, rectFromCorners } from "../features";
import { TwoHandGestures } from "../twoHands";
import type { Action, EngineConfig } from "../types";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME_MS = 33;
const V = { pose: "point", curls: { middle: 0 } } as const;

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
  /** Mueve la mano de x0 a x1 (imagen SIN espejar) en `frames` cuadros. */
  move(x0: number, x1: number, frames: number, extra: Partial<SynthOptions> = {}): Action[] {
    const out: Action[] = [];
    for (let i = 1; i <= frames; i++) out.push(...this.hand({ x: x0 + ((x1 - x0) * i) / frames, y: 0.5, ...extra }));
    return out;
  }
}

const of = (a: Action[], type: Action["type"]) => a.filter((x) => x.type === type);

describe("deslizar con dos dedos", () => {
  // Deslizar viene apagado por defecto: estas pruebas lo activan explícitamente.
  it("la pose de dos dedos se reconoce", () => {
    const f = computeFeatures(synthHand({ x: 0.5, y: 0.5, ...V }), 0.2)!;
    expect(f.vPose).toBe(true);
    expect(computeFeatures(synthHand({ x: 0.5, y: 0.5 }), 0.2)!.vPose).toBe(false);
    expect(computeFeatures(synthHand({ x: 0.5, y: 0.5, pose: "open" }), 0.2)!.vPose).toBe(false);
  });

  it("un movimiento rápido hacia la derecha cambia de pestaña una vez y el cursor no se mueve", () => {
    const h = new Harness({ swipe: true });
    h.hand({ x: 0.6, y: 0.5 }, 12); // apuntando, mano neutra
    h.hand({ x: 0.6, y: 0.5, ...V }, 3);
    // la mano del usuario va hacia SU derecha: en la imagen sin espejar, x baja
    const out = h.move(0.6, 0.4, 6, V);
    expect(of(out, "swipe")).toEqual([{ type: "swipe", dir: "right", target: "tabs" }]);
    expect(of(out, "move")).toHaveLength(0);
    // volver rápido con la pose puesta no dispara el gesto contrario
    expect(of(h.move(0.4, 0.6, 6, V), "swipe")).toHaveLength(0);
    // soltar la pose y repetir hacia la izquierda
    h.hand({ x: 0.6, y: 0.5 }, 4);
    h.hand({ x: 0.6, y: 0.5, ...V }, 3);
    expect(of(h.move(0.6, 0.8, 6, V), "swipe")).toEqual([{ type: "swipe", dir: "left", target: "tabs" }]);
    expect(of(h.log, "leftDown")).toHaveLength(0);
    expect(of(h.log, "rightClick")).toHaveLength(0);
  });

  it("quedarse quieto con la pose permite volver a deslizar sin soltarla", () => {
    const h = new Harness({ swipe: true, swipeTarget: "desktops" });
    h.hand({ x: 0.6, y: 0.5 }, 12);
    h.hand({ x: 0.6, y: 0.5, ...V }, 3);
    h.move(0.6, 0.4, 6, V);
    h.hand({ x: 0.4, y: 0.5, ...V }, 15); // quieto ~0,5 s
    const out = h.move(0.4, 0.2, 6, V);
    expect(of(out, "swipe")).toEqual([{ type: "swipe", dir: "right", target: "desktops" }]);
  });

  it("un movimiento lento no desliza", () => {
    const h = new Harness({ swipe: true });
    h.hand({ x: 0.6, y: 0.5 }, 12);
    h.hand({ x: 0.6, y: 0.5, ...V }, 3);
    expect(of(h.move(0.6, 0.4, 45, V), "swipe")).toHaveLength(0);
  });

  it("por defecto viene apagado: la pose de dos dedos apunta", () => {
    const h = new Harness();
    h.hand({ x: 0.6, y: 0.5 }, 12);
    const out = h.move(0.6, 0.4, 6, V);
    expect(of(out, "swipe")).toHaveLength(0);
    expect(of(out, "move").length).toBeGreaterThan(0);
  });

  it("desactivado, la pose de dos dedos apunta como siempre", () => {
    const h = new Harness({ swipe: false });
    h.hand({ x: 0.6, y: 0.5 }, 12);
    const out = h.move(0.6, 0.4, 6, V);
    expect(of(out, "swipe")).toHaveLength(0);
    expect(of(out, "move").length).toBeGreaterThan(0);
  });

  it("la «V» con el pulgar sobre el anular no hace clic derecho", () => {
    const h = new Harness({ swipe: true });
    h.hand({ x: 0.5, y: 0.5 }, 12);
    h.hand({ x: 0.5, y: 0.5, ...V, ringPinch: 0.15 }, 10);
    expect(of(h.log, "rightClick")).toHaveLength(0);
  });

  it("un clic central sigue funcionando aunque el medio quede extendido al soltar", () => {
    const h = new Harness({ swipe: true });
    h.hand({ x: 0.5, y: 0.5 }, 12);
    // el toque real: medio casi estirado contra el pulgar (con los tres dedos doblados es el pulgar apoyado al apuntar)
    h.hand({ x: 0.5, y: 0.5, middlePinch: 0.15, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } }, 4);
    h.hand({ x: 0.5, y: 0.5, ...V }, 8);
    expect(of(h.log, "middleClick")).toHaveLength(1);
  });
});

describe("zoom con los dos puños", () => {
  const feat = (o: SynthOptions) => computeFeatures(synthHand(o), 0.2)!;
  const fists = (gap: number) => [
    feat({ x: 0.5 - gap / 2, y: 0.5, pose: "fist", hand: "Left" }),
    feat({ x: 0.5 + gap / 2, y: 0.5, pose: "fist", hand: "Right" }),
  ];

  it("separar acerca, juntar aleja, y el puntero espera todo el gesto", () => {
    const g = new TwoHandGestures();
    let t = 1000;
    const acts: Action[] = [];
    let allBusy = true;
    const step = (gap: number) => {
      t += FRAME_MS;
      const r = g.update(fists(gap), t);
      acts.push(...r.actions);
      allBusy &&= r.busy;
    };
    for (let i = 0; i < 6; i++) step(0.3); // se arma
    expect(acts).toHaveLength(0);
    for (let i = 1; i <= 15; i++) step(0.3 + (0.25 * i) / 15); // separar
    const zin = of(acts, "zoom").reduce((s, a) => s + (a as { steps: number }).steps, 0);
    expect(zin).toBeGreaterThanOrEqual(4); // ln(0.55/0.3) ≈ 0,6 → ~6 pasos
    acts.length = 0;
    for (let i = 1; i <= 15; i++) step(0.55 - (0.35 * i) / 15); // juntar
    const zout = of(acts, "zoom").reduce((s, a) => s + (a as { steps: number }).steps, 0);
    expect(zout).toBeLessThanOrEqual(-8);
    expect(allBusy).toBe(true);
    expect(of(acts, "mediaToggle")).toHaveLength(0);
  });

  it("puños quietos no hacen zoom; abrir una mano lo termina", () => {
    const g = new TwoHandGestures();
    let t = 1000;
    const acts: Action[] = [];
    for (let i = 0; i < 30; i++) acts.push(...g.update(fists(0.35), (t += FRAME_MS)).actions);
    expect(acts).toHaveLength(0);
    expect(g.zooming()).toBe(true);
    const open = [feat({ x: 0.3, y: 0.5, pose: "open", hand: "Left" }), fists(0.35)[1]];
    for (let i = 0; i < 10; i++) g.update(open, (t += FRAME_MS));
    expect(g.zooming()).toBe(false);
  });

  it("desactivado no hace nada", () => {
    const g = new TwoHandGestures({ zoom: false });
    let t = 1000;
    for (let i = 0; i < 10; i++) g.update(fists(0.3), (t += FRAME_MS));
    for (let i = 1; i <= 10; i++) expect(g.update(fists(0.3 + i * 0.03), (t += FRAME_MS)).actions).toHaveLength(0);
  });

  it("el puño de la mano que controla no hace scroll mientras dura el zoom", () => {
    const h = new Harness();
    h.hand({ x: 0.5, y: 0.5 }, 12);
    for (let i = 0; i < 20; i++) {
      h.engine.suspend(h.t + 150); // lo que hace el worker mientras el zoom está ocupado
      h.hand({ x: 0.5, y: 0.5 - i * 0.01, pose: "fist" });
    }
    expect(of(h.log, "scroll")).toHaveLength(0);
    expect(of(h.log, "leftDown")).toHaveLength(0);
  });
});

describe("clic por permanencia", () => {
  it("cursor quieto hace un clic; hay que moverse para el siguiente", () => {
    const h = new Harness({ dwellClick: true, dwellMs: 800 });
    h.hand({ x: 0.6, y: 0.5 }, 40); // la mano aparece y queda quieta: no cuenta todavía
    expect(of(h.log, "leftDown")).toHaveLength(0);
    h.move(0.6, 0.5, 8); // mover
    h.hand({ x: 0.5, y: 0.5 }, 35); // ~1,1 s quieto
    expect(of(h.log, "leftDown")).toHaveLength(1);
    expect(of(h.log, "leftUp")).toHaveLength(1);
    h.hand({ x: 0.5, y: 0.5 }, 60); // sigue quieto: no repite
    expect(of(h.log, "leftDown")).toHaveLength(1);
    h.move(0.5, 0.42, 8);
    h.hand({ x: 0.42, y: 0.5 }, 35);
    expect(of(h.log, "leftDown")).toHaveLength(2);
  });

  it("el progreso sube mientras espera y moverse lo reinicia", () => {
    const h = new Harness({ dwellClick: true, dwellMs: 900 });
    h.hand({ x: 0.6, y: 0.5 }, 10);
    h.move(0.6, 0.5, 8);
    h.hand({ x: 0.5, y: 0.5 }, 15);
    const mid = h.engine.update(synthHand({ x: 0.5, y: 0.5 }), (h.t += FRAME_MS)).dwell;
    expect(mid).toBeGreaterThan(0.3);
    expect(mid).toBeLessThan(1);
    h.move(0.5, 0.4, 6);
    const after = h.engine.update(synthHand({ x: 0.4, y: 0.5 }), (h.t += FRAME_MS)).dwell;
    expect(after).toBeLessThan(0.2);
  });

  it("apagado no hace clics", () => {
    const h = new Harness();
    h.hand({ x: 0.6, y: 0.5 }, 10);
    h.move(0.6, 0.5, 8);
    h.hand({ x: 0.5, y: 0.5 }, 60);
    expect(of(h.log, "leftDown")).toHaveLength(0);
  });

  it("una pinza no suma un clic por permanencia encima", () => {
    const h = new Harness({ dwellClick: true, dwellMs: 800 });
    h.hand({ x: 0.6, y: 0.5 }, 10);
    h.move(0.6, 0.5, 8);
    h.hand({ x: 0.5, y: 0.5 }, 5);
    for (const p of [0.8, 0.6, 0.4, 0.2, 0.15, 0.15, 0.15]) h.hand({ x: 0.5, y: 0.5, pinch: p });
    for (const p of [0.4, 0.7, 1, 1.1, 1.1]) h.hand({ x: 0.5, y: 0.5, pinch: p });
    h.hand({ x: 0.5, y: 0.5 }, 40);
    expect(of(h.log, "leftDown")).toHaveLength(1);
  });
});
