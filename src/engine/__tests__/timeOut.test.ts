import { describe, expect, it } from "vitest";
import type { GateVerdict } from "../faceId";
import { computeFeatures, type HandFeatures } from "../features";
import { findTimeOut, T_COOLDOWN_MS, T_HOLD_MS, TimeOutGesture, type TimeOutResult } from "../timeOut";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME = 66; // ~15 fps, como la PC objetivo
const f = (o: SynthOptions): HandFeatures => computeFeatures(synthHand(o), 0.2)!;

/** «T»: mano plana arriba y la otra vertical debajo, con los dedos tocando la palma */
const TOP = f({ x: 0.5, y: 0.45, pose: "open", roll: -90 });
const TOP_OTHER_SIDE = f({ x: 0.5, y: 0.45, pose: "open", roll: 90 });
const BOTTOM = f({ x: 0.5, y: 0.6, pose: "open" });
const T = [BOTTOM, TOP];

class Run {
  t = 1000;
  readonly g = new TimeOutGesture();
  readonly events: TimeOutResult["event"][] = [];
  last: TimeOutResult | null = null;
  step(hands: HandFeatures[], ms: number, gate?: Parameters<TimeOutGesture["update"]>[2]) {
    for (let e = 0; e < ms; e += FRAME) {
      this.t += FRAME;
      this.last = this.g.update(hands, this.t, gate);
      if (this.last.event) this.events.push(this.last.event);
    }
  }
}

describe("tiempo fuera («T») para pausar y reactivar", () => {
  it("reconoce la «T» con la mano de arriba hacia cualquier lado", () => {
    expect(findTimeOut(T)).toBe(1);
    expect(findTimeOut([TOP_OTHER_SIDE, BOTTOM])).toBe(0);
  });

  it("no la confunde con otras posturas de dos manos", () => {
    // dos palmas abiertas, una al lado de la otra
    expect(findTimeOut([f({ x: 0.3, y: 0.5, pose: "open" }), f({ x: 0.7, y: 0.5, pose: "open" })])).toBe(-1);
    // mano horizontal y otra vertical, pero separadas
    expect(findTimeOut([TOP, f({ x: 0.8, y: 0.6, pose: "open" })])).toBe(-1);
    // la vertical arriba de la horizontal (una «T» invertida)
    expect(findTimeOut([f({ x: 0.5, y: 0.45, pose: "open", roll: -90 }), f({ x: 0.5, y: 0.25, pose: "open" })])).toBe(-1);
    // la de abajo con el puño cerrado
    expect(findTimeOut([TOP, f({ x: 0.5, y: 0.6, pose: "fist" })])).toBe(-1);
    // una sola mano
    expect(findTimeOut([TOP])).toBe(-1);
  });

  it("sostenida un momento cambia una sola vez; hay que deshacerla para repetir", () => {
    const r = new Run();
    r.step(T, T_HOLD_MS - 2 * FRAME);
    expect(r.events).toEqual([]);
    expect(r.last!.holding).toBe(true);
    r.step(T, 3000);
    expect(r.events).toEqual(["toggle"]);
    r.step([BOTTOM], 500);
    r.step(T, T_COOLDOWN_MS);
    expect(r.events).toEqual(["toggle", "toggle"]);
  });

  it("una «T» corta no hace nada y perder un cuadro no la corta", () => {
    const r = new Run();
    r.step(T, 300);
    r.step([], 400);
    r.step(T, 300);
    expect(r.events).toEqual([]);
    r.step([TOP], FRAME); // MediaPipe pierde una mano un cuadro
    r.step(T, 300);
    expect(r.events).toEqual(["toggle"]);
  });

  it("con «solo el admin», espera la cara y no cambia si no es el admin", () => {
    let verdict: GateVerdict = "pending";
    const gate = () => verdict;
    const r = new Run();
    r.step(T, T_HOLD_MS + 500, gate);
    expect(r.events).toEqual([]);
    expect(r.last!.progress).toBe(1);
    verdict = "ok";
    r.step(T, FRAME, gate);
    expect(r.events).toEqual(["toggle"]);

    const s = new Run();
    verdict = "no";
    s.step(T, T_HOLD_MS + 500, gate);
    expect(s.events).toEqual(["denied"]);
  });
});
