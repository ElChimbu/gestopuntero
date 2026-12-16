import { describe, expect, it } from "vitest";
import { computeFeatures } from "../features";
import {
  KEY_CHANGE_MS,
  KEY_HOLD_MS,
  KEY_STEP_TIMEOUT_MS,
  keyPoseOf,
  KeySequencer,
  type KeyEvent,
  type KeyPose,
} from "../gestureKey";
import { synthHand, type SynthOptions } from "./synthHand";

const pose = (o: Partial<SynthOptions>) => keyPoseOf(computeFeatures(synthHand({ x: 0.5, y: 0.5, ...o }), 0.2)!);

describe("posturas de la llave", () => {
  it("reconoce las seis posturas de la lista", () => {
    expect(pose({ pose: "open" })).toBe("open");
    expect(pose({ pose: "fist" })).toBe("fist");
    expect(pose({ pose: "point" })).toBe("point");
    expect(pose({ pose: "point", curls: { middle: 0 } })).toBe("v");
    expect(pose({ pose: "L" })).toBe("l");
    expect(pose({ pose: "call" })).toBe("call");
  });

  it("también con la mano girada", () => {
    expect(pose({ pose: "fist", yaw: 30 })).toBe("fist");
    expect(pose({ pose: "open", roll: 20 })).toBe("open");
    expect(pose({ pose: "call", yaw: -25 })).toBe("call");
  });

  it("la pinza y la garra no cuentan", () => {
    expect(pose({ pose: "open", pinch: 0.1 })).toBeNull();
    expect(pose({ pose: "claw" })).toBeNull();
  });
});

/** sostiene cada postura `ms` a 15 fps; null = mano relajada o fuera de cámara */
function play(seq: KeySequencer, steps: [KeyPose | null, number][], t0 = 0) {
  const events: KeyEvent[] = [];
  let t = t0;
  for (const [p, ms] of steps) {
    for (const end = t + ms; t < end; t += 66) {
      const e = seq.update(p, t);
      if (e) events.push(e);
    }
  }
  return { events, t };
}

const HOLD = KEY_HOLD_MS + 150;

describe("secuencia de la llave", () => {
  it("cuenta cada postura sostenida y completa la secuencia", () => {
    const s = new KeySequencer(4);
    const { events } = play(s, [
      ["fist", HOLD],
      ["v", HOLD],
      ["call", HOLD],
      ["open", HOLD],
    ]);
    expect(events.filter((e) => e.type === "step").length).toBe(3);
    expect(events.at(-1)).toEqual({ type: "done", sequence: ["fist", "v", "call", "open"] });
  });

  it("una postura breve no cuenta", () => {
    const s = new KeySequencer(3);
    const { events } = play(s, [
      ["fist", KEY_HOLD_MS - 200],
      [null, 300],
    ]);
    expect(events).toEqual([]);
    expect(s.entered).toBe(0);
  });

  it("repetir una postura pide soltarla y volver; sostenerla no la cuenta dos veces", () => {
    const s = new KeySequencer(3);
    let r = play(s, [["fist", HOLD * 3]]);
    expect(s.entered).toBe(1);
    r = play(s, [
      [null, KEY_CHANGE_MS + 100],
      ["fist", HOLD],
      ["open", HOLD],
    ], r.t);
    expect(r.events.at(-1)).toEqual({ type: "done", sequence: ["fist", "fist", "open"] });
  });

  it("un cuadro raro suelto entre dos posturas iguales no cuenta como soltar", () => {
    const s = new KeySequencer(3);
    let r = play(s, [["fist", HOLD]]);
    r = play(s, [
      [null, 66],
      ["fist", HOLD],
    ], r.t);
    expect(s.entered).toBe(1);
  });

  it("sin una postura nueva por un rato, empieza de nuevo", () => {
    const s = new KeySequencer(3);
    let r = play(s, [["fist", HOLD], [null, 300]]);
    expect(s.entered).toBe(1);
    r = play(s, [[null, KEY_STEP_TIMEOUT_MS]], r.t);
    expect(r.events).toEqual([{ type: "timeout" }]);
    expect(s.entered).toBe(0);
  });

  it("después de completar, la última postura sostenida no arranca otra secuencia", () => {
    const s = new KeySequencer(3);
    const r = play(s, [["fist", HOLD], ["v", HOLD], ["open", HOLD * 4]]);
    expect(r.events.filter((e) => e.type === "done").length).toBe(1);
    expect(s.entered).toBe(0);
  });

  it("muestra qué postura se está sosteniendo y cuánto falta", () => {
    const s = new KeySequencer(3);
    play(s, [["v", 330]]);
    const h = s.holding(330);
    expect(h?.pose).toBe("v");
    expect(h!.progress).toBeGreaterThan(0.3);
    expect(h!.progress).toBeLessThan(1);
  });
});
