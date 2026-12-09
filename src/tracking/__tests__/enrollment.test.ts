import { describe, expect, it } from "vitest";
import { synthHandSeen, type SynthOptions } from "../../engine/__tests__/synthHand";
import type { HandFrame } from "../../engine/types";
import { EXTRA_MS, GestureEnrollment, NEGATIVES_MS, PREP_MS, ZONE_NEED, ZONES_MAX_MS } from "../enrollment";
import type { RawHand } from "../recorder";

const TH = { pinchClose: 0.32, triggerClose: 0.4, tipWeight: 0.2 };
const ROCK: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { middle: 1, ring: 1 } };

/** la mano cruda como la manda el worker; `scale` < 1 = más lejos de la cámara */
function raw(h: HandFrame, scale = 1): RawHand {
  const w = h.landmarks[0];
  const lm = new Float32Array(63);
  h.landmarks.forEach((p, i) => {
    lm[i * 3] = w.x + (p.x - w.x) * scale;
    lm[i * 3 + 1] = w.y + (p.y - w.y) * scale;
    lm[i * 3 + 2] = p.z * scale;
  });
  const world = new Float32Array(63);
  h.world!.forEach((p, i) => {
    world[i * 3] = p.x;
    world[i * 3 + 1] = p.y;
    world[i * 3 + 2] = p.z;
  });
  return { lm, world, handedness: h.handedness ?? "Right", aspect: h.aspect };
}

class Feed {
  t = 0;
  constructor(readonly e: GestureEnrollment) {}
  frames(o: SynthOptions | null, n: number, scale = 1) {
    for (let i = 0; i < n; i++) {
      this.t += 70;
      // un temblor chico, como una mano real
      const j = o ? { ...o, yaw: (o.yaw ?? 0) + 3 * Math.sin(this.t), roll: (o.roll ?? 0) + 3 * Math.cos(this.t) } : null;
      this.e.frame(j ? raw(synthHandSeen(j), scale) : null, this.t);
    }
  }
  /** gira la mano de a poco de una vista a otra */
  turn(from: Partial<SynthOptions>, to: Partial<SynthOptions>, base: SynthOptions, n = 10) {
    for (let i = 1; i <= n; i++) {
      const k = i / n;
      const lerp = (key: "yaw" | "pitch" | "roll") => (from[key] ?? 0) + ((to[key] ?? 0) - (from[key] ?? 0)) * k;
      this.frames({ ...base, yaw: lerp("yaw"), pitch: lerp("pitch"), roll: lerp("roll") }, 1);
    }
  }
  count(id: number) {
    return this.e.view(this.t).zones[id].count;
  }
}

const prepFrames = Math.ceil(PREP_MS / 70) + 1;

describe("registro de un gesto propio por zonas", () => {
  it("llena las zonas siguiendo las indicaciones y graba el uso normal", () => {
    const f = new Feed(new GestureEnrollment(0, TH, "zones", true));
    f.frames(ROCK, prepFrames);
    expect(f.e.phase).toBe("zones");
    expect(f.e.view(f.t).hint).toMatch(/De frente/);
    f.frames(ROCK, 16);
    expect(f.count(0)).toBe(ZONE_NEED);
    expect(f.e.view(f.t).hint).toMatch(/costado/);
    for (const v of [{ yaw: 35 }, { yaw: -35 }, { pitch: 30 }, { roll: 45 }]) {
      f.turn({}, v, ROCK);
      f.frames({ ...ROCK, ...v }, 14);
      f.turn(v, {}, ROCK);
    }
    expect(f.e.view(f.t).hint).toMatch(/Alejala/);
    f.frames(ROCK, 14, 0.6);
    expect(f.e.phase).toBe("negatives");
    for (const pose of ["point", "open", "fist"] as const) f.frames({ x: 0.5, y: 0.5, pose }, Math.ceil(NEGATIVES_MS / 70 / 3) + 1);
    expect(f.e.phase).toBe("done");
    const r = f.e.result();
    expect(new Set(r.samples.map((s) => s.zone))).toEqual(new Set([0, 1, 2, 3, 4, 5]));
    expect(r.negatives.length).toBeGreaterThanOrEqual(10);
  });

  it("un salto a otra postura no cuenta para ninguna zona", () => {
    const f = new Feed(new GestureEnrollment(0, TH, "zones"));
    f.frames(ROCK, prepFrames + 16);
    // de golpe, puño girado: no es el gesto
    f.frames({ x: 0.5, y: 0.5, pose: "fist", yaw: 35 }, 14);
    expect(f.count(1) + f.count(2)).toBe(0);
    // la misma postura girada de a poco sí
    f.turn({}, { yaw: 35 }, ROCK);
    f.frames({ ...ROCK, yaw: 35 }, 14);
    expect(f.count(1) + f.count(2)).toBe(ZONE_NEED);
  });

  it("se puede terminar antes con de frente y dos zonas más", () => {
    const f = new Feed(new GestureEnrollment(0, TH, "zones"));
    f.frames(ROCK, prepFrames + 16);
    expect(f.e.canFinish).toBe(false);
    for (const v of [{ yaw: 35 }, { yaw: -35 }]) {
      f.turn({}, v, ROCK);
      f.frames({ ...ROCK, ...v }, 14);
      f.turn(v, {}, ROCK);
    }
    expect(f.e.canFinish).toBe(true);
    f.e.finishNow(f.t);
    expect(f.e.phase).toBe("done");
  });

  it("sin la mano a la vista, falla con un motivo", () => {
    const f = new Feed(new GestureEnrollment(0, TH, "zones"));
    f.frames(null, Math.ceil((PREP_MS + ZONES_MAX_MS) / 70) + 2);
    expect(f.e.phase).toBe("failed");
    expect(f.e.error).toMatch(/perspectivas/);
  });

  it("agregar una perspectiva graba un momento en su propia zona", () => {
    const f = new Feed(new GestureEnrollment(0, TH, "extra", false, 7));
    f.frames({ ...ROCK, yaw: 50 }, prepFrames + Math.ceil(EXTRA_MS / 70) + 1);
    expect(f.e.phase).toBe("done");
    const r = f.e.result();
    expect(r.samples.length).toBeGreaterThanOrEqual(8);
    expect(r.samples.every((s) => s.zone === 7)).toBe(true);
  });
});
