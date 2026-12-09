import { describe, expect, it } from "vitest";
import { GestureEngine } from "../gestureEngine";
import { rectFromCorners } from "../features";
import { EXIT_SPEED, IDLE_MS, MAGNIFIER_MS } from "../magnifier";
import type { Action, EngineConfig, EngineOutput } from "../types";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME_MS = 33;

class Harness {
  t = 1000;
  readonly engine: GestureEngine;
  readonly log: Action[] = [];
  last!: EngineOutput;

  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine({ magnifier: true, magnifierLevel: 2, ...cfg }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.log.push(...this.engine.setEnabled(true));
  }

  hand(o: SynthOptions | null, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      this.last = this.engine.update(o ? synthHand(o) : null, this.t);
      out.push(...this.last.actions);
    }
    this.log.push(...out);
    return out;
  }

  /** mano abierta que se mueve hasta (x, y) y queda quieta `ms` */
  moveAndRest(x: number, y: number, ms: number) {
    this.hand({ x: 0.45, y: 0.5, pinch: 1.2 }, 10);
    for (let k = 1; k <= 10; k++) this.hand({ x: 0.45 + ((x - 0.45) * k) / 10, y, pinch: 1.2 });
    this.hand({ x, y, pinch: 1.2 }, Math.ceil(ms / FRAME_MS));
  }

  get cursor() {
    return this.last.cursor!;
  }
}

const OPEN = MAGNIFIER_MS + 600;

describe("lupa de precisión", () => {
  it("se abre con el cursor quieto, alrededor del cursor y del tamaño del aumento", () => {
    const h = new Harness();
    h.moveAndRest(0.55, 0.5, OPEN);
    const v = h.last.magnifier!;
    expect(v).not.toBeNull();
    expect(v.level).toBe(2);
    expect(v.w).toBeCloseTo(0.5, 5);
    expect(v.h).toBeCloseTo(0.5, 5);
    const c = h.cursor;
    // el cursor queda en la misma proporción dentro de la zona que dentro de la pantalla
    expect((c.x - v.x) / v.w).toBeCloseTo(c.x, 3);
    expect((c.y - v.y) / v.h).toBeCloseTo(c.y, 3);
  });

  it("apagada o con el clic por permanencia no se abre", () => {
    for (const cfg of [{ magnifier: false }, { dwellClick: true }]) {
      const h = new Harness(cfg);
      h.moveAndRest(0.55, 0.5, OPEN);
      expect(h.last.magnifier).toBeNull();
    }
  });

  it("adentro, la mano mueve el cursor la mitad con aumento 2", () => {
    const a = new Harness({ magnifier: false });
    const b = new Harness();
    for (const h of [a, b]) h.moveAndRest(0.55, 0.5, OPEN);
    expect(b.last.magnifier).not.toBeNull();
    const a0 = a.cursor;
    const b0 = b.cursor;
    for (const h of [a, b]) {
      for (let k = 1; k <= 20; k++) h.hand({ x: 0.55 + (0.03 * k) / 20, y: 0.5, pinch: 1.2 });
      h.hand({ x: 0.58, y: 0.5, pinch: 1.2 }, 15);
    }
    expect(b.last.magnifier).not.toBeNull();
    const da = Math.abs(a.cursor.x - a0.x);
    const db = Math.abs(b.cursor.x - b0.x);
    expect(da).toBeGreaterThan(0.02);
    expect(db / da).toBeGreaterThan(0.4);
    expect(db / da).toBeLessThan(0.6);
  });

  it("un clic adentro se hace donde está el cursor, cierra la lupa y el cursor no salta", () => {
    const h = new Harness();
    h.moveAndRest(0.55, 0.5, OPEN);
    for (let k = 1; k <= 10; k++) h.hand({ x: 0.55 + (0.02 * k) / 10, y: 0.5, pinch: 1.2 });
    h.hand({ x: 0.57, y: 0.5, pinch: 1.2 }, 10);
    const before = h.cursor;
    for (let k = 1; k <= 5; k++) h.hand({ x: 0.57, y: 0.5, pinch: 1.2 - (1.05 * k) / 5 });
    h.hand({ x: 0.57, y: 0.5, pinch: 0.15 }, 3);
    const down = h.log.filter((a) => a.type === "leftDown");
    expect(down.length).toBe(1);
    const d = down[0] as { x: number; y: number };
    expect(Math.abs(d.x - before.x)).toBeLessThan(0.003);
    expect(h.last.magnifier).toBeNull();
    // soltar y seguir: el cursor sigue desde el clic, no salta a donde apuntaría la mano sin lupa
    for (let k = 1; k <= 5; k++) h.hand({ x: 0.57, y: 0.5, pinch: 0.15 + (1.05 * k) / 5 });
    h.hand({ x: 0.57, y: 0.5, pinch: 1.2 }, 10);
    expect(Math.abs(h.cursor.x - before.x)).toBeLessThan(0.01);
    // quieto de nuevo: no se vuelve a abrir sin mover el cursor
    h.hand({ x: 0.57, y: 0.5, pinch: 1.2 }, Math.ceil(OPEN / FRAME_MS));
    expect(h.last.magnifier).toBeNull();
  });

  it("un movimiento rápido la cierra sin que el cursor salte", () => {
    const h = new Harness();
    h.moveAndRest(0.55, 0.5, OPEN);
    const c = h.cursor;
    // ~0,05 de imagen por cuadro: mucho más rápido que el umbral de salida
    expect(0.05 / (0.4 * (FRAME_MS / 1000))).toBeGreaterThan(EXIT_SPEED);
    h.hand({ x: 0.5, y: 0.5, pinch: 1.2 });
    h.hand({ x: 0.45, y: 0.5, pinch: 1.2 });
    expect(h.last.magnifier).toBeNull();
    expect(Math.hypot(h.cursor.x - c.x, h.cursor.y - c.y)).toBeLessThan(0.2);
  });

  it("quieta mucho tiempo, o al perder la mano o pausar, se cierra", () => {
    const h = new Harness();
    h.moveAndRest(0.55, 0.5, OPEN);
    expect(h.last.magnifier).not.toBeNull();
    h.hand({ x: 0.55, y: 0.5, pinch: 1.2 }, Math.ceil((IDLE_MS + 200) / FRAME_MS));
    expect(h.last.magnifier).toBeNull();

    const lost = new Harness();
    lost.moveAndRest(0.55, 0.5, OPEN);
    lost.hand(null, 40);
    expect(lost.last.magnifier).toBeNull();

    const paused = new Harness();
    paused.moveAndRest(0.55, 0.5, OPEN);
    paused.engine.setEnabled(false);
    paused.hand({ x: 0.55, y: 0.5, pinch: 1.2 });
    expect(paused.last.magnifier).toBeNull();
  });

  it("el puño (scroll) la cierra", () => {
    const h = new Harness();
    h.moveAndRest(0.55, 0.5, OPEN);
    h.hand({ x: 0.55, y: 0.5, pose: "fist" }, 10);
    expect(h.last.magnifier).toBeNull();
  });
});
