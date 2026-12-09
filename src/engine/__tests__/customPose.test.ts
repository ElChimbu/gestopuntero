import { describe, expect, it } from "vitest";
import { ruleLabel } from "../../tracking/recorder";
import {
  buildTemplate,
  checkGesture,
  CustomPoseTracker,
  HOLD_MS,
  matchGesture,
  poseDescriptor,
  templateDistance,
  type CustomGesture,
  type PoseSample,
} from "../customPose";
import { computeFeatures } from "../features";
import { synthHand, synthHandSeen, type SynthOptions } from "./synthHand";

const TH = { pinchClose: 0.35, triggerClose: 0.45 };
const ROCK: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { middle: 1, ring: 1 } };

function read(o: SynthOptions, view = false) {
  const h = view ? synthHandSeen(o) : synthHand(o);
  const d = poseDescriptor(h.landmarks, h.world, h.aspect, h.handedness)!;
  const f = computeFeatures(h, 0.2)!;
  return { d, label: ruleLabel(f, TH) };
}

/** «grabación» en una zona: la pose con variaciones chicas de giro y de flexión, como una mano real */
function zoneSamples(o: SynthOptions, zone: number, n = 40, view = false): PoseSample[] {
  const out: PoseSample[] = [];
  for (let i = 0; i < n; i++) {
    const k = Math.sin(i * 1.7);
    const r = read(
      {
        ...o,
        x: 0.45 + 0.1 * Math.cos(i),
        yaw: (o.yaw ?? 0) + 8 * k,
        pitch: (o.pitch ?? 0) + 6 * Math.cos(i * 2.3),
        roll: (o.roll ?? 0) + 10 * k,
        curls: Object.fromEntries(Object.entries({ ...o.curls }).map(([f, c]) => [f, Math.min(1, Math.max(0, (c ?? 0) - 0.05 * k))])),
      },
      view,
    );
    out.push({ d: r.d, zone, label: r.label });
  }
  return out;
}

const record = (o: SynthOptions) => buildTemplate(zoneSamples(o, 0))!.template;

/** registro por zonas como lo hace la app: de frente, girada a cada lado, inclinada, rotada */
function recordZones(o: SynthOptions) {
  return buildTemplate([
    ...zoneSamples(o, 0, 16, true),
    ...zoneSamples({ ...o, yaw: 32 }, 1, 16, true),
    ...zoneSamples({ ...o, yaw: -32 }, 2, 16, true),
    ...zoneSamples({ ...o, pitch: 28 }, 3, 16, true),
    ...zoneSamples({ ...o, roll: 40 }, 4, 16, true),
  ])!;
}

const gesture = (o: SynthOptions, id = "g", zones = false): CustomGesture => ({
  id,
  name: id,
  hotkey: { ctrl: true, alt: false, shift: false, win: false, vk: 0x53 },
  template: zones ? recordZones(o).template : record(o),
  enabled: true,
});

const OTHERS: SynthOptions[] = [
  { x: 0.5, y: 0.5, pose: "point" },
  { x: 0.5, y: 0.5, pose: "open" },
  { x: 0.5, y: 0.5, pose: "fist" },
  { x: 0.5, y: 0.5, pose: "call" },
  { x: 0.5, y: 0.5, pose: "L" },
  { x: 0.5, y: 0.5, pose: "claw" },
  { x: 0.5, y: 0.5, pose: "open", curls: { ring: 1, pinky: 1 } }, // «V»
  { x: 0.5, y: 0.5, pose: "point", pinch: 0.1 },
];

describe("gestos propios (grabados por el usuario)", () => {
  it("reconoce la postura grabada en otro lugar, girada y con la otra mano", () => {
    const g = [gesture(ROCK)];
    for (const o of [
      ROCK,
      { ...ROCK, x: 0.2, y: 0.7 },
      { ...ROCK, roll: 35 },
      { ...ROCK, yaw: 25 },
      { ...ROCK, hand: "Left" as const },
    ]) {
      const r = read(o);
      expect(matchGesture(g, r.d, r.label), JSON.stringify(o)).toBe(0);
    }
  });

  it("no la confunde con los gestos del motor", () => {
    const g = [gesture(ROCK)];
    for (const o of OTHERS) {
      const r = read(o);
      expect(matchGesture(g, r.d, r.label), JSON.stringify(o)).toBe(-1);
    }
  });

  it("con dos gestos propios elige el que corresponde", () => {
    const three: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { pinky: 1, ring: 1, middle: 0 } };
    const g = [gesture(ROCK, "rock"), gesture({ x: 0.5, y: 0.5, pose: "open", curls: { index: 1, middle: 1 } }, "dos")];
    expect(matchGesture(g, read(ROCK).d, read(ROCK).label)).toBe(0);
    const dos = read({ x: 0.5, y: 0.5, pose: "open", curls: { index: 1, middle: 1 } });
    expect(matchGesture(g, dos.d, dos.label)).toBe(1);
    // la plantilla de «rock» queda lejos de un tres
    expect(templateDistance(g[0].template, read(three).d)).toBeGreaterThan(g[0].template.threshold);
  });

  it("dispara una vez sostenida y quieta; hay que soltarla para repetir", () => {
    const tr = new CustomPoseTracker();
    const palm = { x: 0.5, y: 0.5, size: 0.15 };
    let t = 0;
    const fired: number[] = [];
    const run = (match: number, ms: number, p: typeof palm | null = palm) => {
      for (let e = 0; e < ms; e += 66) {
        t += 66;
        const r = tr.update(match, p, t);
        if (r.fired >= 0) fired.push(r.fired);
      }
    };
    run(0, HOLD_MS - 150);
    expect(fired).toEqual([]);
    run(0, 3000);
    expect(fired).toEqual([0]);
    run(-1, 1500);
    run(0, HOLD_MS + 200);
    expect(fired).toEqual([0, 0]);
  });

  it("moviendo la mano no dispara", () => {
    const tr = new CustomPoseTracker();
    let t = 0;
    let fired = 0;
    for (let i = 0; i < 40; i++) {
      t += 66;
      // la palma recorre ~1,5 palmas por segundo
      if (tr.update(0, { x: 0.3 + i * 0.015, y: 0.5, size: 0.15 }, t).fired >= 0) fired++;
    }
    expect(fired).toBe(0);
  });
});

describe("registro por zonas (como una huella)", () => {
  // ángulos que no se grabaron: intermedios, combinados y un poco más allá
  const UNSEEN: Partial<SynthOptions>[] = [
    { yaw: 18 },
    { yaw: -20 },
    { yaw: 40 },
    { pitch: 15 },
    { pitch: 35 },
    { yaw: 15, pitch: 15 },
    { yaw: -25, roll: 20 },
    { roll: 55 },
  ];

  it("con una sola toma de frente, la mano muy girada (deformada como en la cámara) no la reconoce", () => {
    const g = [gesture(ROCK)];
    for (const v of [{ yaw: 40 }, { pitch: 35 }]) {
      const r = read({ ...ROCK, ...v }, true);
      expect(matchGesture(g, r.d, r.label), JSON.stringify(v)).toBe(-1);
    }
  });

  it("registrada por zonas, reconoce ángulos que no se grabaron", () => {
    const g = [gesture(ROCK, "rock", true)];
    for (const v of UNSEEN) {
      const r = read({ ...ROCK, ...v }, true);
      expect(matchGesture(g, r.d, r.label), JSON.stringify(v)).toBe(0);
    }
  });

  it("registrada por zonas, sigue sin confundir los gestos del motor desde ningún ángulo", () => {
    const g = [gesture(ROCK, "rock", true)];
    for (const o of OTHERS) {
      for (const v of [{}, { yaw: 30 }, { yaw: -30 }, { pitch: 25 }, { roll: 40 }]) {
        const r = read({ ...o, ...v }, true);
        expect(matchGesture(g, r.d, r.label), JSON.stringify({ ...o, ...v })).toBe(-1);
      }
    }
  });

  it("el umbral no alcanza las posturas de uso normal grabadas", () => {
    // «cuatro dedos» se parece mucho a la palma abierta
    const four: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { pinky: 1 } };
    const negatives = zoneSamples({ x: 0.5, y: 0.5, pose: "open" }, 0, 30, true).map((x) => ({ d: x.d, label: "open" }));
    const free = recordZones(four).template;
    const capped = buildTemplate(
      [
        ...zoneSamples(four, 0, 16, true),
        ...zoneSamples({ ...four, yaw: 32 }, 1, 16, true),
        ...zoneSamples({ ...four, yaw: -32 }, 2, 16, true),
        ...zoneSamples({ ...four, pitch: 28 }, 3, 16, true),
      ],
      { negatives },
    )!.template;
    for (const n of negatives) expect(templateDistance(capped, n.d)).toBeGreaterThan(capped.threshold);
    expect(capped.threshold).toBeLessThanOrEqual(free.threshold);
  });

  it("guarda pocas muestras por zona y pesos por coordenada", () => {
    const { template, zones } = recordZones(ROCK);
    expect(zones).toBe(5);
    expect(template.frames.length).toBe(40);
    expect(new Set(template.views).size).toBe(5);
    expect(template.weights).toHaveLength(60);
    const avg = template.weights!.reduce((a, b) => a + b, 0) / 60;
    expect(avg).toBeCloseTo(1, 1);
  });

  it("el diagnóstico dice si lo bloquean las reglas", () => {
    const g = gesture(ROCK, "rock", true);
    const r = read(ROCK, true);
    expect(checkGesture(g, r.d, r.label)).toMatchObject({ blocked: false });
    expect(checkGesture(g, r.d, "fist").blocked).toBe(true);
    expect(checkGesture(g, r.d, r.label).score).toBeLessThan(1);
  });
});
