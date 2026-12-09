import { describe, expect, it } from "vitest";
import { synthHand, type SynthOptions } from "../../engine/__tests__/synthHand";
import {
  CLAPS_EXPECTED,
  evaluateMotion,
  evaluateSamples,
  MOTION_MS,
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

describe("movimientos: perilla y aplauso", () => {
  const step = (label: PoseLabel) => POSES.find((p) => p.id === label)!;
  const sample = (label: PoseLabel, t: number, o: SynthOptions, i?: number) => {
    const r = raw(o);
    return { label, t, hand: r.handedness, aspect: r.aspect, lm: Array.from(r.lm), world: r.world ? Array.from(r.world) : null, ...(i ? { i } : {}) };
  };
  const set = (labels: PoseLabel[], samples: SampleSet["samples"]): SampleSet => ({
    format: "gestopuntero.muestras",
    version: 1,
    createdAt: "",
    labels,
    settings: SETTINGS,
    samples,
  });
  const CLAW = { x: 0.5, y: 0.5, pose: "claw" as const };

  /** garra quieta, girada hasta `deg` (roll negativo = horario para el usuario) y abierta, tres veces */
  function knob(label: PoseLabel, deg: number) {
    const out: SampleSet["samples"] = [];
    let t = 0;
    for (let rep = 0; rep < 3; rep++) {
      for (let k = 0; k < 10; k++) out.push(sample(label, (t += 70), CLAW));
      for (let k = 1; k <= 12; k++) out.push(sample(label, (t += 70), { ...CLAW, roll: (-deg * k) / 12 }));
      for (let k = 0; k < 8; k++) out.push(sample(label, (t += 70), { x: 0.5, y: 0.5, pose: "open" }));
    }
    return out;
  }

  it("la perilla horaria cuenta como subir y la antihoraria como bajar", () => {
    const up = evaluateMotion(set(["knobUp"], knob("knobUp", 40)), "knobUp")!;
    expect(up.hit).toBe(1);
    expect(up.detail).toMatch(/^subió [1-9]\d* y bajó 0 pasos/);
    // girar para el otro lado en el paso de subir: reconocido 0 %
    const wrong = evaluateMotion(set(["knobUp"], knob("knobUp", -40)), "knobUp")!;
    expect(wrong.hit).toBe(0);
    expect(evaluateMotion(set(["knobDown"], knob("knobDown", -40)), "knobDown")!.hit).toBe(1);
  });

  it("una garra que no gira no mueve el volumen", () => {
    const still: SampleSet["samples"] = [];
    for (let t = 0; t < 3000; t += 70) still.push(sample("knobUp", t, CLAW));
    const r = evaluateMotion(set(["knobUp"], still), "knobUp")!;
    expect(r.hit).toBe(0);
    expect(r.detail).toMatch(/^no se movió el volumen · garra en 100 %/);
  });

  it("cuenta los aplausos con las dos manos de cada cuadro", () => {
    const out: SampleSet["samples"] = [];
    let t = 0;
    for (let c = 0; c < CLAPS_EXPECTED; c++) {
      for (let k = 0; k <= 6; k++) {
        const left = 0.25 + (0.22 * k) / 6;
        t += 33;
        out.push(sample("clap", t, { x: left, y: 0.5, pose: "open", hand: "Left", roll: -70 }));
        out.push(sample("clap", t, { x: 1 - left, y: 0.5, pose: "open", hand: "Right", roll: 70 }, 1));
      }
      for (let k = 0; k < 5; k++) out.push(sample("clap", (t += 33), { x: 0.5, y: 0.5, pose: "open" }));
      // separarlas y esperar más que el enfriamiento
      for (let k = 0; k < 40; k++) {
        t += 33;
        out.push(sample("clap", t, { x: 0.25, y: 0.5, pose: "open", hand: "Left", roll: -70 }));
        out.push(sample("clap", t, { x: 0.75, y: 0.5, pose: "open", hand: "Right", roll: 70 }, 1));
      }
    }
    const r = evaluateMotion(set(["clap"], out), "clap")!;
    expect(r.hit).toBe(1);
    expect(r.detail).toMatch(/^3 aplausos reconocidos/);
    // con una sola mano a la vista no hay aplauso
    const one = evaluateMotion(set(["clap"], out.filter((x) => !x.i)), "clap")!;
    expect(one.hit).toBe(0);
  });

  it("el grabador guarda la otra mano solo en el aplauso, y los movimientos duran más", () => {
    const s = new RecorderSession(0, [step("point"), step("clap")]);
    const other = raw({ x: 0.75, y: 0.5, hand: "Right" });
    let t = run(s, 0, PREP_MS + REC_MS + 500, () => raw({ x: 0.5, y: 0.5 }));
    expect(s.view(t).index).toBe(1);
    for (const end = t + PREP_MS + MOTION_MS - 1000; t < end; t += FRAME) s.frame(raw({ x: 0.3, y: 0.5 }), t, [other]);
    expect(s.done).toBe(false);
    for (const end = t + 2000; t < end; t += FRAME) s.frame(raw({ x: 0.3, y: 0.5 }), t, [other]);
    expect(s.done).toBe(true);
    const d = s.dataset(SETTINGS);
    expect(d.samples.filter((x) => x.label === "point" && x.i).length).toBe(0);
    const clap = d.samples.filter((x) => x.label === "clap");
    expect(clap.filter((x) => x.i === 1).length).toBe(clap.filter((x) => !x.i).length);
  });

  it("la tabla general evalúa los movimientos aparte, sin pasarlos por las reglas de posturas", () => {
    const scores = evaluateSamples(set(["point", "knobUp"], [sample("point", 0, { x: 0.5, y: 0.5 }), ...knob("knobUp", 40)]));
    expect(scores.map((p) => p.label)).toEqual(["point", "knobUp"]);
    expect(scores[1].detail).toBeDefined();
  });
});

describe("movimientos: «T» de pausa y cambiar de ventana", () => {
  const sample = (label: PoseLabel, t: number, o: SynthOptions, i?: number) => {
    const r = raw(o);
    return { label, t, hand: r.handedness, aspect: r.aspect, lm: Array.from(r.lm), world: r.world ? Array.from(r.world) : null, ...(i ? { i } : {}) };
  };
  const set = (label: PoseLabel, samples: SampleSet["samples"]): SampleSet => ({
    format: "gestopuntero.muestras",
    version: 1,
    createdAt: "",
    labels: [label],
    settings: SETTINGS,
    samples,
  });
  const TOP = { x: 0.5, y: 0.45, pose: "open" as const, roll: -90 };
  const BOTTOM = { x: 0.5, y: 0.6, pose: "open" as const };

  it("cuenta las «T» sostenidas y separadas", () => {
    const out: SampleSet["samples"] = [];
    let t = 0;
    for (let rep = 0; rep < 3; rep++) {
      // un segundo de «T»
      for (let k = 0; k < 15; k++) {
        t += 66;
        out.push(sample("timeOut", t, BOTTOM));
        out.push(sample("timeOut", t, TOP, 1));
      }
      // deshacerla: las dos manos abiertas a los costados, más que el enfriamiento
      for (let k = 0; k < 30; k++) {
        t += 66;
        out.push(sample("timeOut", t, { x: 0.3, y: 0.5, pose: "open" }));
        out.push(sample("timeOut", t, { x: 0.7, y: 0.5, pose: "open" }, 1));
      }
    }
    const r = evaluateMotion(set("timeOut", out), "timeOut")!;
    expect(r.hit).toBe(1);
    expect(r.detail).toMatch(/^3 «T» reconocidas/);
    // con una sola mano a la vista no hay «T»
    expect(evaluateMotion(set("timeOut", out.filter((x) => !x.i)), "timeOut")!.hit).toBe(0);
  });

  it("cuenta los cambios de ventana completos: abrir, pasar con el pulgar y elegir", () => {
    const L = { x: 0.7, y: 0.5, hand: "Left" as const };
    const CALL = { ...L, pose: "call" as const };
    const PRESS = { ...CALL, trigger: 0.15 };
    const out: SampleSet["samples"] = [];
    let t = 0;
    const push = (o: SynthOptions, n: number) => {
      for (let k = 0; k < n; k++) out.push(sample("windowSwitch", (t += 70), o));
    };
    for (let rep = 0; rep < 3; rep++) {
      push(CALL, 5);
      push(PRESS, 3);
      push(CALL, 3);
      push(PRESS, 3);
      push(CALL, 3);
      push({ ...L, pose: "open" }, 10);
    }
    const r = evaluateMotion(set("windowSwitch", out), "windowSwitch")!;
    expect(r.detail).toMatch(/^se abrió 3 veces · 6 pasos con el pulgar · eligió 3, canceló 0/);
    expect(r.hit).toBe(1);
    // abrir y cerrar con el puño (cancelar) no es un cambio completo
    const cancel: SampleSet["samples"] = [];
    t = 0;
    for (let rep = 0; rep < 3; rep++) {
      for (let k = 0; k < 5; k++) cancel.push(sample("windowSwitch", (t += 70), CALL));
      for (let k = 0; k < 10; k++) cancel.push(sample("windowSwitch", (t += 70), { ...L, pose: "fist" }));
      for (let k = 0; k < 10; k++) cancel.push(sample("windowSwitch", (t += 70), { ...L, pose: "open" }));
    }
    expect(evaluateMotion(set("windowSwitch", cancel), "windowSwitch")!.hit).toBe(0);
  });
});

describe("movimientos: chasquido, marco y zoom", () => {
  const sample = (label: PoseLabel, t: number, o: SynthOptions, i?: number) => {
    const r = raw(o);
    return { label, t, hand: r.handedness, aspect: r.aspect, lm: Array.from(r.lm), world: r.world ? Array.from(r.world) : null, ...(i ? { i } : {}) };
  };
  const set = (label: PoseLabel, samples: SampleSet["samples"]): SampleSet => ({
    format: "gestopuntero.muestras",
    version: 1,
    createdAt: "",
    labels: [label],
    settings: SETTINGS,
    samples,
  });

  it("cuenta los chasquidos con el motor (preparar con pulgar y medio y golpear la palma)", () => {
    const C = { x: 0.5, y: 0.5 };
    const PRE = { ...C, middlePinch: 0.12, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } };
    const POST = { ...C, pinch: 0.6, curls: { middle: 1, ring: 1, pinky: 1 } };
    const out: SampleSet["samples"] = [];
    let t = 0;
    const push = (o: SynthOptions, n: number) => {
      for (let k = 0; k < n; k++) out.push(sample("snap", (t += 33), o));
    };
    push(C, 20);
    for (let rep = 0; rep < 3; rep++) {
      push(PRE, 6);
      push(POST, 6);
      push(C, 30);
    }
    const r = evaluateMotion(set("snap", out), "snap")!;
    expect(r.detail).toMatch(/^3 chasquidos reconocidos/);
    expect(r.hit).toBe(1);
    // apuntar sin chasquear: nada
    const still: SampleSet["samples"] = [];
    for (let k = 0; k < 60; k++) still.push(sample("snap", k * 33, C));
    expect(evaluateMotion(set("snap", still), "snap")!.hit).toBe(0);
  });

  it("cuenta los marcos sostenidos con las dos «L»", () => {
    const BL = { x: 0.72, y: 0.7, pose: "L" as const, hand: "Left" as const, roll: -90 };
    const TR = { x: 0.3, y: 0.3, pose: "L" as const, hand: "Left" as const, roll: 90 };
    const out: SampleSet["samples"] = [];
    let t = 0;
    for (let rep = 0; rep < 3; rep++) {
      for (let k = 0; k < 20; k++) {
        t += 33;
        out.push(sample("frame", t, BL));
        out.push(sample("frame", t, TR, 1));
      }
      for (let k = 0; k < 50; k++) {
        t += 33;
        out.push(sample("frame", t, { ...BL, pose: "open" }));
        out.push(sample("frame", t, { ...TR, pose: "open" }, 1));
      }
    }
    const r = evaluateMotion(set("frame", out), "frame")!;
    expect(r.detail).toMatch(/^3 marcos reconocidos · dos «L» en/);
    expect(r.hit).toBe(1);
  });

  /** dos puños cerrados a la vez que se separan (o se juntan), y las manos abiertas para volver */
  function zoom(label: PoseLabel, from: number, to: number) {
    const out: SampleSet["samples"] = [];
    let t = 0;
    const two = (gap: number, pose: "fist" | "open") => {
      t += 33;
      out.push(sample(label, t, { x: 0.5 - gap / 2, y: 0.5, pose, hand: "Left" }));
      out.push(sample(label, t, { x: 0.5 + gap / 2, y: 0.5, pose, hand: "Right" }, 1));
    };
    for (let rep = 0; rep < 3; rep++) {
      for (let k = 0; k < 6; k++) two(from, "fist");
      for (let k = 1; k <= 15; k++) two(from + ((to - from) * k) / 15, "fist");
      for (let k = 0; k < 15; k++) two(to, "open");
    }
    return set(label, out);
  }

  it("el zoom separando los puños acerca y juntándolos aleja", () => {
    const zin = evaluateMotion(zoom("zoomIn", 0.3, 0.55), "zoomIn")!;
    expect(zin.hit).toBe(1);
    expect(zin.detail).toMatch(/^acercó [1-9]\d* y alejó 0 pasos/);
    expect(evaluateMotion(zoom("zoomOut", 0.55, 0.3), "zoomOut")!.hit).toBe(1);
    // hacerlo al revés en el paso de acercar: 0 %
    expect(evaluateMotion(zoom("zoomIn", 0.55, 0.3), "zoomIn")!.hit).toBe(0);
  });
});
