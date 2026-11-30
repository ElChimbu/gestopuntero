import { describe, expect, it } from "vitest";
import { GestureEngine } from "../gestureEngine";
import { rectFromCorners } from "../features";
import { Action, EngineConfig } from "../types";
import { synthHand, SynthOptions } from "./synthHand";

const FRAME_MS = 70; // ritmo de la PC objetivo (13–15 fps)

class Harness {
  t = 1000;
  readonly engine: GestureEngine;
  readonly log: Action[] = [];

  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine({ clickMode: "pistol", ...cfg }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.log.push(...this.engine.setEnabled(true));
  }

  hand(o: SynthOptions | null, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      out.push(...this.engine.update(o ? synthHand(o) : null, this.t).actions);
    }
    this.log.push(...out);
    return out;
  }

  /** Pistola: pose «L» con el pulgar a `trigger` palmas del costado del índice. */
  gun(trigger: number, pos = CENTER, n = 1): Action[] {
    return this.hand({ ...pos, pose: "L", trigger }, n);
  }

  /** El pulgar baja (o sube) de a poco, como en una mano real a 14 fps. */
  triggerTo(from: number, to: number, steps: number, pos = CENTER): Action[] {
    const out: Action[] = [];
    for (let i = 1; i <= steps; i++) out.push(...this.gun(from + ((to - from) * i) / steps, pos));
    out.push(...this.gun(to, pos, 2));
    return out;
  }

  cursor() {
    return this.engine.update(null, this.t).cursor!;
  }
}

const CENTER = { x: 0.5, y: 0.5 };
const COCKED = 1.1;
const FIRED = 0.2;
const count = (a: Action[], type: Action["type"]) => a.filter((x) => x.type === type).length;

describe("gatillo de pistola", () => {
  it("bajar el pulgar pulsa y levantarlo suelta, una sola vez", () => {
    const h = new Harness();
    h.gun(COCKED, CENTER, 8);
    const down = h.triggerTo(COCKED, FIRED, 3);
    expect(count(down, "leftDown")).toBe(1);
    expect(h.engine.isButtonDown).toBe(true);
    h.gun(FIRED, CENTER, 20); // sostenido ~1,4 s
    expect(count(h.log, "leftDown")).toBe(1);
    const up = h.triggerTo(FIRED, COCKED, 3);
    expect(count(up, "leftUp")).toBe(1);
    expect(h.engine.isButtonDown).toBe(false);
  });

  it("con el pulgar apoyado desde el principio no dispara: primero hay que cargarlo", () => {
    const h = new Harness();
    h.gun(FIRED, CENTER, 30);
    expect(count(h.log, "leftDown")).toBe(0);
    h.triggerTo(FIRED, COCKED, 3);
    h.gun(COCKED, CENTER, 4);
    h.triggerTo(COCKED, FIRED, 3);
    expect(count(h.log, "leftDown")).toBe(1);
  });

  it("la pinza pulgar-índice no hace clic en modo pistola", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 8);
    for (const p of [0.9, 0.6, 0.3, 0.15, 0.15, 0.15]) h.hand({ ...CENTER, pinch: p });
    h.hand({ ...CENTER, pinch: 0.15 }, 10);
    expect(count(h.log, "leftDown")).toBe(0);
  });

  it("el clic va donde apuntabas antes de bajar el pulgar, aunque la mano se corra", () => {
    const h = new Harness();
    h.gun(COCKED, CENTER, 15);
    const aim = h.cursor();
    // mientras el pulgar baja, la mano se corre (como pasa al hacer fuerza)
    const steps = [0.75, 0.55, 0.35, FIRED, FIRED];
    let down: Action | undefined;
    steps.forEach((tr, i) => {
      const out = h.gun(tr, { x: CENTER.x + 0.004 * (i + 1), y: CENTER.y + 0.003 * (i + 1) });
      down ??= out.find((a) => a.type === "leftDown");
    });
    expect(down).toBeDefined();
    const d = down as Extract<Action, { type: "leftDown" }>;
    expect(Math.abs(d.x - aim.x)).toBeLessThan(0.004);
    expect(Math.abs(d.y - aim.y)).toBeLessThan(0.004);
  });

  it("gatillo sostenido y mano en movimiento = arrastre", () => {
    const h = new Harness();
    h.gun(COCKED, CENTER, 8);
    h.triggerTo(COCKED, FIRED, 3);
    for (let i = 1; i <= 10; i++) h.gun(FIRED, { x: CENTER.x - 0.01 * i, y: CENTER.y });
    expect(h.engine.currentState).toBe("dragging");
    const iDown = h.log.findIndex((a) => a.type === "leftDown");
    const movesAfter = h.log.slice(iDown).filter((a) => a.type === "move").length;
    expect(movesAfter).toBeGreaterThan(3);
    h.triggerTo(FIRED, COCKED, 3);
    expect(count(h.log, "leftUp")).toBe(1);
  });

  it("si se pierde la mano con el gatillo abajo, se suelta el botón", () => {
    const h = new Harness();
    h.gun(COCKED, CENTER, 8);
    h.triggerTo(COCKED, FIRED, 3);
    expect(h.engine.isButtonDown).toBe(true);
    h.hand(null, 6);
    expect(count(h.log, "leftUp")).toBe(1);
    expect(h.engine.isButtonDown).toBe(false);
  });

  it("un puño no dispara aunque el pulgar quede sobre el índice", () => {
    const h = new Harness({ scrollEnterFrames: 99 }); // sin scroll, para mirar solo el gatillo
    h.gun(COCKED, CENTER, 8);
    h.hand({ ...CENTER, pose: "fist" }, 12);
    expect(count(h.log, "leftDown")).toBe(0);
  });

  it("el clic derecho con el anular sigue andando", () => {
    const h = new Harness();
    h.gun(COCKED, CENTER, 8);
    for (const r of [0.8, 0.5, 0.25, 0.15, 0.15, 0.15]) h.hand({ ...CENTER, pose: "L", ringPinch: r });
    expect(count(h.log, "rightClick")).toBe(1);
    expect(count(h.log, "leftDown")).toBe(0);
  });

  it("a 14 fps la pinza también vuelve al punto de antes del gesto", () => {
    const h = new Harness({ clickMode: "pinch" });
    h.hand({ ...CENTER, pinch: 1.2 }, 15);
    const aim = h.cursor();
    let down: Action | undefined;
    [0.6, 0.4, 0.25, 0.15, 0.15, 0.15].forEach((p, i) => {
      const out = h.hand({ x: CENTER.x + 0.004 * (i + 1), y: CENTER.y + 0.003 * (i + 1), pinch: p });
      down ??= out.find((a) => a.type === "leftDown");
    });
    expect(down).toBeDefined();
    const d = down as Extract<Action, { type: "leftDown" }>;
    expect(Math.abs(d.x - aim.x)).toBeLessThan(0.004);
    expect(Math.abs(d.y - aim.y)).toBeLessThan(0.004);
  });

  it("en modo pinza el gatillo no hace nada", () => {
    const h = new Harness({ clickMode: "pinch" });
    h.gun(COCKED, CENTER, 8);
    h.triggerTo(COCKED, FIRED, 3);
    h.gun(FIRED, CENTER, 10);
    expect(count(h.log, "leftDown")).toBe(0);
  });
});
