import { describe, expect, it } from "vitest";
import { synthHandSeen, type SynthOptions } from "../../engine/__tests__/synthHand";
import { poseDescriptor, type PoseSample } from "../../engine/customPose";
import { computeFeatures } from "../../engine/features";
import {
  newCustomGesture,
  nextExtraZone,
  sanitizeCustomGestures,
  sanitizeNegatives,
  templateFromEnrollment,
  zoneCount,
} from "../customGestures";
import { HOTKEY_KEYS, hotkeyLabel, hotkeyVkAllowed } from "../hotkeys";
import { ruleLabel } from "../recorder";

const TH = { pinchClose: 0.32, triggerClose: 0.4 };
const HK = { ctrl: true, alt: false, shift: true, win: false, vk: 0x53 };
const ROCK: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { middle: 1, ring: 1 } };

function zone(o: SynthOptions, z: number, n = 14): PoseSample[] {
  return Array.from({ length: n }, (_, i) => {
    const h = synthHandSeen({ ...o, yaw: (o.yaw ?? 0) + 6 * Math.sin(i), roll: (o.roll ?? 0) + 8 * Math.cos(i * 1.3) });
    return { d: poseDescriptor(h.landmarks, h.world, h.aspect, h.handedness)!, zone: z, label: ruleLabel(computeFeatures(h, 0.2)!, TH) };
  });
}

const zones = (o: SynthOptions) => [...zone(o, 0), ...zone({ ...o, yaw: 32 }, 1), ...zone({ ...o, yaw: -32 }, 2), ...zone({ ...o, pitch: 28 }, 3)];

describe("Mis gestos: de lo registrado a la plantilla", () => {
  it("arma la plantilla por zonas sin avisos para una postura nueva", () => {
    const r = templateFromEnrollment(zones(ROCK), [], []);
    expect(r.error).toBeNull();
    expect(r.zones).toBe(4);
    expect(zoneCount(r.template!)).toBe(4);
    expect(r.warnings).toEqual([]);
  });

  it("avisa si se parece a un gesto del motor, al uso normal o a otro gesto propio", () => {
    const fist = templateFromEnrollment(zones({ x: 0.5, y: 0.5, pose: "fist" }), [], []);
    expect(fist.template!.conflicts).toContain("fist");
    expect(fist.warnings.join(" ")).toMatch(/Puño/);

    const first = newCustomGesture("Rock", HK, templateFromEnrollment(zones(ROCK), [], []).template!);
    expect(templateFromEnrollment(zones(ROCK), [], [first]).warnings.join(" ")).toMatch(/«Rock»/);

    // el uso normal incluye justo esta postura: el umbral queda en el piso y avisa
    const negatives = zone(ROCK, 0, 20).map((x) => ({ d: Array.from(x.d), label: x.label }));
    expect(templateFromEnrollment(zones(ROCK), negatives, []).warnings.join(" ")).toMatch(/uso|normalmente/);
  });

  it("mejorar un gesto suma las zonas nuevas a las que tenía", () => {
    const base = templateFromEnrollment(zone(ROCK, 0, 20), [], []).template!;
    expect(zoneCount(base)).toBe(1);
    const better = templateFromEnrollment([...zone({ ...ROCK, yaw: 32 }, 1), ...zone({ ...ROCK, roll: 40 }, 4)], [], [], base);
    expect(zoneCount(better.template!)).toBe(3);
    const extra = nextExtraZone(better.template!);
    expect(extra).toBeGreaterThanOrEqual(6);
    const more = templateFromEnrollment(zone({ ...ROCK, yaw: 55 }, extra, 10), [], [], better.template!);
    expect(zoneCount(more.template!)).toBe(4);
  });

  it("con muy pocos cuadros no graba", () => {
    const r = templateFromEnrollment(zone(ROCK, 0, 5), [], []);
    expect(r.template).toBeNull();
    expect(r.error).toMatch(/muy poco/);
  });

  it("una configuración dañada no rompe la carga, y los gestos de antes siguen valiendo", () => {
    const ok = newCustomGesture("", HK, templateFromEnrollment(zones(ROCK), [], []).template!);
    expect(ok.name).toBe("Mi gesto");
    expect(sanitizeCustomGestures("nada")).toEqual([]);
    const legacy = { ...ok, id: "viejo", template: { frames: ok.template.frames.slice(0, 30), threshold: 0.5, conflict: "fist" } };
    const out = sanitizeCustomGestures([
      ok,
      { id: 1 },
      { ...ok, template: { frames: [[1, 2]], threshold: 1 } },
      legacy,
      { ...ok, id: "malas-zonas", template: { ...ok.template, views: [1, 2], weights: [1] } },
    ]);
    expect(out.map((g) => g.id)).toEqual([ok.id, "viejo", "malas-zonas"]);
    expect(out[0].enabled).toBe(true);
    expect(out[1].template.conflicts).toEqual(["fist"]);
    expect(out[1].template.views).toBeUndefined();
    expect(out[2].template.views).toBeUndefined();
    expect(out[2].template.weights).toBeUndefined();
    expect(sanitizeNegatives([{ d: ok.template.frames[0], label: "open" }, { d: [1], label: "x" }, null])).toHaveLength(1);
  });

  it("todas las teclas ofrecidas las acepta Rust, y los modificadores sueltos no", () => {
    for (const k of HOTKEY_KEYS) expect(hotkeyVkAllowed(k.vk), k.label).toBe(true);
    for (const vk of [0x01, 0x02, 0x10, 0x11, 0x12, 0x5b]) expect(hotkeyVkAllowed(vk)).toBe(false);
    expect(hotkeyLabel(HK)).toBe("Ctrl + Mayús + S");
  });
});
