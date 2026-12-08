import { describe, expect, it } from "vitest";
import { rectFromCorners } from "../features";
import { GestureEngine } from "../gestureEngine";
import type { Action, PointerMode } from "../types";
import { synthHand, type SynthOptions } from "./synthHand";

type Move = Extract<Action, { type: "move" }>;

class Run {
  t = 1000;
  readonly e: GestureEngine;
  readonly log: Action[] = [];
  constructor(mode: PointerMode) {
    this.e = new GestureEngine({ pointerMode: mode, clickMode: "pinch" }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.log.push(...this.e.setEnabled(true));
  }
  hand(o: SynthOptions | null, n = 1) {
    for (let i = 0; i < n; i++) {
      this.t += 70;
      this.log.push(...this.e.update(o ? synthHand(o) : null, this.t).actions);
    }
  }
  /** mueve la mano en línea recta, de a poco */
  sweep(from: number, to: number, y = 0.5, pose: SynthOptions["pose"] = "point") {
    const n = 15;
    for (let i = 0; i <= n; i++) this.hand({ x: from + ((to - from) * i) / n, y, pose, pinch: 1.2 });
  }
  moves(): Move[] {
    return this.log.filter((a): a is Move => a.type === "move");
  }
  last(): Move {
    const m = this.moves();
    return m[m.length - 1];
  }
}

describe("modo apoyado (como un touchpad)", () => {
  it("al sacar la mano y volver en otro lugar, el cursor sigue desde donde quedó", () => {
    const r = new Run("relative");
    r.hand({ x: 0.5, y: 0.5, pinch: 1.2 }, 8);
    r.sweep(0.5, 0.42);
    const before = r.last();
    r.hand(null, 10); // se saca la mano
    const n = r.moves().length;
    r.hand({ x: 0.6, y: 0.4, pinch: 1.2 }, 6); // vuelve lejos de donde estaba
    const after = r.moves().slice(n);
    for (const m of after) {
      expect(Math.abs(m.x - before.x)).toBeLessThan(0.02);
      expect(Math.abs(m.y - before.y)).toBeLessThan(0.02);
    }
    // y moverla sigue desplazando el cursor desde ahí
    r.sweep(0.6, 0.56, 0.4);
    expect(Math.abs(r.last().x - before.x)).toBeGreaterThan(0.03);
  });

  it("en el modo normal, en cambio, la mano señala el lugar (salta)", () => {
    const r = new Run("absolute");
    r.hand({ x: 0.5, y: 0.5, pinch: 1.2 }, 8);
    r.sweep(0.5, 0.42);
    const before = r.last();
    r.hand(null, 10);
    r.hand({ x: 0.6, y: 0.4, pinch: 1.2 }, 8);
    expect(Math.abs(r.last().x - before.x)).toBeGreaterThan(0.1);
  });

  it("la mano abierta entera es el embrague: se reubica sin mover el cursor", () => {
    const r = new Run("relative");
    r.hand({ x: 0.5, y: 0.5, pinch: 1.2 }, 8);
    r.sweep(0.5, 0.44);
    const before = r.last();
    const n = r.moves().length;
    r.sweep(0.44, 0.56, 0.5, "open"); // abierta, de vuelta al otro lado
    for (const m of r.moves().slice(n)) expect(Math.abs(m.x - before.x)).toBeLessThan(0.01);
    // al volver a apuntar no salta
    r.hand({ x: 0.56, y: 0.5, pinch: 1.2 }, 4);
    expect(Math.abs(r.last().x - before.x)).toBeLessThan(0.02);
    // y el mismo recorrido de antes lleva el cursor más lejos todavía (como con un mouse)
    r.sweep(0.56, 0.5);
    const dir = Math.sign(before.x - r.moves()[0].x);
    expect((r.last().x - before.x) * dir).toBeGreaterThan(0.05);
  });
});
