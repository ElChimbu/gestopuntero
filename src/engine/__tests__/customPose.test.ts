import { describe, expect, it } from "vitest";
import { ruleLabel } from "../../tracking/recorder";
import {
  buildTemplate,
  CustomPoseTracker,
  HOLD_MS,
  matchGesture,
  poseDescriptor,
  templateDistance,
  type CustomGesture,
} from "../customPose";
import { computeFeatures } from "../features";
import { synthHand, type SynthOptions } from "./synthHand";

const TH = { pinchClose: 0.35, triggerClose: 0.45 };
const ROCK: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { middle: 1, ring: 1 } };

function read(o: SynthOptions) {
  const h = synthHand(o);
  const d = poseDescriptor(h.landmarks, h.world, h.aspect, h.handedness)!;
  const f = computeFeatures(h, 0.2)!;
  return { d, label: ruleLabel(f, TH) };
}

/** «grabación»: la pose con variaciones chicas de giro y de flexión, como una mano real */
function record(o: SynthOptions, n = 40) {
  const descs: Float32Array[] = [];
  const labels: string[] = [];
  for (let i = 0; i < n; i++) {
    const k = Math.sin(i * 1.7);
    const r = read({
      ...o,
      x: 0.45 + 0.1 * Math.cos(i),
      yaw: (o.yaw ?? 0) + 8 * k,
      pitch: (o.pitch ?? 0) + 6 * Math.cos(i * 2.3),
      roll: (o.roll ?? 0) + 10 * k,
      curls: Object.fromEntries(Object.entries({ ...o.curls }).map(([f, c]) => [f, Math.min(1, Math.max(0, (c ?? 0) - 0.05 * k))])),
    });
    descs.push(r.d);
    labels.push(r.label);
  }
  return buildTemplate(descs, labels)!;
}

const gesture = (o: SynthOptions, id = "g"): CustomGesture => ({
  id,
  name: id,
  hotkey: { ctrl: true, alt: false, shift: false, win: false, vk: 0x53 },
  template: record(o),
  enabled: true,
});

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
    const others: SynthOptions[] = [
      { x: 0.5, y: 0.5, pose: "point" },
      { x: 0.5, y: 0.5, pose: "open" },
      { x: 0.5, y: 0.5, pose: "fist" },
      { x: 0.5, y: 0.5, pose: "call" },
      { x: 0.5, y: 0.5, pose: "L" },
      { x: 0.5, y: 0.5, pose: "claw" },
      { x: 0.5, y: 0.5, pose: "open", curls: { ring: 1, pinky: 1 } }, // «V»
      { x: 0.5, y: 0.5, pose: "point", pinch: 0.1 },
    ];
    for (const o of others) {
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
