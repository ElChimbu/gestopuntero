import { describe, expect, it } from "vitest";
import { synthHand, type SynthOptions } from "../../engine/__tests__/synthHand";
import {
  evaluateSamples,
  MAX_REC_MS,
  MIN_FRAMES,
  POSES,
  PREP_MS,
  REC_MS,
  RecorderSession,
  samplesFileName,
  type PoseLabel,
  type RawHand,
  type SampleSet,
} from "../recorder";

const FRAME = 70;
const SETTINGS = { tipWeight: 0.2, pinchClose: 0.32, triggerClose: 0.4 };

function raw(o: SynthOptions): RawHand {
  const h = synthHand(o);
  const flat = (v: { x: number; y: number; z: number }[]) => Float32Array.from(v.flatMap((p) => [p.x, p.y, p.z]));
  return { lm: flat(h.landmarks), world: h.world ? flat(h.world) : null, handedness: h.handedness ?? null, aspect: h.aspect };
}

/** corre la sesión `ms` milisegundos con la mano que devuelve `hand(t)` */
function run(s: RecorderSession, from: number, ms: number, hand: (t: number) => RawHand | null): number {
  let t = from;
  for (; t < from + ms; t += FRAME) s.frame(hand(t), t);
  return t;
}

describe("grabador de muestras", () => {
  it("no graba mientras te preparás y después etiqueta cada cuadro con la pose", () => {
    const s = new RecorderSession(0, POSES.slice(0, 2));
    let t = run(s, 0, PREP_MS - FRAME, () => raw({ x: 0.5, y: 0.5 }));
    expect(s.count).toBe(0);
    expect(s.view(t).phase).toBe("prep");
    t = run(s, t, REC_MS + 500, () => raw({ x: 0.5, y: 0.5 }));
    const set = s.dataset(SETTINGS);
    expect(set.samples.length).toBeGreaterThanOrEqual(MIN_FRAMES);
    expect(set.samples.every((x) => x.label === "point" && x.t >= PREP_MS)).toBe(true);
    expect(s.view(t).index).toBe(1);
    expect(s.view(t).phase).toBe("prep");
  });

  it("sin mano a la vista no avanza (hasta un máximo) y no guarda nada", () => {
    const s = new RecorderSession(0, POSES.slice(0, 1));
    let t = run(s, 0, PREP_MS + REC_MS + 1000, () => null);
    expect(s.done).toBe(false);
    expect(s.view(t).handVisible).toBe(false);
    t = run(s, t, MAX_REC_MS, () => null);
    expect(s.done).toBe(true);
    expect(s.count).toBe(0);
  });

  it("recorre todas las poses y termina; saltear también avanza", () => {
    const s = new RecorderSession(0, POSES.slice(0, 3));
    s.skip(10);
    expect(s.view(10).index).toBe(1);
    run(s, 20, 2 * (PREP_MS + REC_MS + 1000), () => raw({ x: 0.5, y: 0.5 }));
    expect(s.done).toBe(true);
    const labels = new Set(s.dataset(SETTINGS).samples.map((x) => x.label));
    expect([...labels].sort()).toEqual(["fist", "open"]);
  });

  it("guarda solo números redondeados, sin imagen, y el JSON vuelve igual", () => {
    const s = new RecorderSession(0, POSES.slice(0, 1));
    run(s, 0, PREP_MS + REC_MS + 500, () => raw({ x: 0.5, y: 0.5 }));
    const set = s.dataset(SETTINGS, new Date(0));
    const back = JSON.parse(JSON.stringify(set)) as SampleSet;
    expect(back).toEqual(set);
    const smp = set.samples[0];
    expect(smp.lm).toHaveLength(63);
    expect(Object.keys(smp).sort()).toEqual(["aspect", "hand", "label", "lm", "t", "world"]);
    expect(smp.lm.every((v) => Math.abs(v * 1e5 - Math.round(v * 1e5)) < 1e-6)).toBe(true);
  });

  it("el nombre de archivo lleva fecha y hora, sin caracteres raros", () => {
    expect(samplesFileName(new Date(2026, 11, 8, 9, 5, 3))).toBe("muestras-20261208-090503");
  });
});

describe("evaluación de las reglas actuales", () => {
  const set = (poses: [PoseLabel, SynthOptions][]): SampleSet => ({
    format: "gestopuntero.muestras",
    version: 1,
    createdAt: "",
    labels: poses.map(([l]) => l),
    settings: SETTINGS,
    samples: poses.flatMap(([label, o]) =>
      [0, 10, -10].map((yaw, i) => {
        const r = raw({ ...o, yaw });
        return { label, t: i, hand: r.handedness, aspect: r.aspect, lm: Array.from(r.lm), world: r.world ? Array.from(r.world) : null };
      }),
    ),
  });

  it("reconoce las posturas claras de una mano sintética", () => {
    const scores = evaluateSamples(
      set([
        ["point", { x: 0.5, y: 0.5 }],
        ["open", { x: 0.5, y: 0.5, pose: "open" }],
        ["fist", { x: 0.5, y: 0.5, pose: "fist" }],
        ["pinch", { x: 0.5, y: 0.5, pinch: 0.1 }],
        ["pistol", { x: 0.5, y: 0.5, pose: "L", trigger: 1.1 }],
        ["call", { x: 0.5, y: 0.5, pose: "call" }],
        ["claw", { x: 0.5, y: 0.5, pose: "claw" }],
      ]),
    );
    for (const s of scores) expect([s.label, s.hit]).toEqual([s.label, 1]);
  });

  it("cuenta con qué se confunde una pose mal hecha", () => {
    // «pinza» grabada con los dedos separados: las reglas leen apuntar
    const [s] = evaluateSamples(set([["pinch", { x: 0.5, y: 0.5, pinch: 1.2 }]]));
    expect(s.hit).toBe(0);
    expect(s.confused).not.toBeNull();
    expect(s.confusedShare).toBe(1);
  });
});
