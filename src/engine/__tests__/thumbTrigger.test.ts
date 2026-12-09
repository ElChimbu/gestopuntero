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
    this.engine = new GestureEngine({ clickMode: "both", ...cfg }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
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

describe("sin modo pistola: bajar el pulgar contra el índice no hace clic", () => {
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

  it("en ningún modo de clic el gatillo hace nada", () => {
    for (const clickMode of ["pinch", "snap", "both"] as const) {
      const h = new Harness({ clickMode });
      h.gun(COCKED, CENTER, 8);
      h.triggerTo(COCKED, FIRED, 3);
      h.gun(FIRED, CENTER, 10);
      expect(count(h.log, "leftDown")).toBe(0);
    }
  });
});
