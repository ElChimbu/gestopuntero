import { describe, expect, it } from "vitest";
import { synthHand, type SynthOptions } from "../../engine/__tests__/synthHand";
import { newCustomGesture, sanitizeCustomGestures, templateFromSamples } from "../customGestures";
import { HOTKEY_KEYS, hotkeyLabel, hotkeyVkAllowed } from "../hotkeys";
import type { Sample } from "../recorder";

const TH = { pinchClose: 0.32, triggerClose: 0.4, tipWeight: 0.2 };
const HK = { ctrl: true, alt: false, shift: true, win: false, vk: 0x53 };

function samples(o: SynthOptions, n = 30): Sample[] {
  return Array.from({ length: n }, (_, i) => {
    const h = synthHand({ ...o, yaw: 6 * Math.sin(i), roll: (o.roll ?? 0) + 8 * Math.cos(i * 1.3) });
    return {
      label: "custom" as const,
      t: i * 66,
      hand: h.handedness ?? null,
      aspect: h.aspect,
      lm: h.landmarks.flatMap((p) => [p.x, p.y, p.z]),
      world: h.world ? h.world.flatMap((p) => [p.x, p.y, p.z]) : null,
    };
  });
}

const ROCK: SynthOptions = { x: 0.5, y: 0.5, pose: "open", curls: { middle: 1, ring: 1 } };

describe("Mis gestos: de lo grabado a la plantilla", () => {
  it("arma la plantilla sin avisos para una postura nueva", () => {
    const r = templateFromSamples(samples(ROCK), [], TH);
    expect(r.error).toBeNull();
    expect(r.template!.frames.length).toBeGreaterThan(10);
    expect(r.warnings).toEqual([]);
  });

  it("avisa si se parece a un gesto del motor o a otro gesto propio", () => {
    const fist = templateFromSamples(samples({ x: 0.5, y: 0.5, pose: "fist" }), [], TH);
    expect(fist.template!.conflict).toBe("fist");
    expect(fist.warnings.join(" ")).toMatch(/Puño/);

    const first = newCustomGesture("Rock", HK, templateFromSamples(samples(ROCK), [], TH).template!);
    const again = templateFromSamples(samples(ROCK), [first], TH);
    expect(again.warnings.join(" ")).toMatch(/«Rock»/);
  });

  it("con muy pocos cuadros no graba", () => {
    const r = templateFromSamples(samples(ROCK, 5), [], TH);
    expect(r.template).toBeNull();
    expect(r.error).toMatch(/muy poco/);
  });

  it("una configuración dañada no rompe la carga", () => {
    const ok = newCustomGesture("", HK, templateFromSamples(samples(ROCK), [], TH).template!);
    expect(ok.name).toBe("Mi gesto");
    expect(sanitizeCustomGestures("nada")).toEqual([]);
    const out = sanitizeCustomGestures([ok, { id: 1 }, { ...ok, template: { frames: [[1, 2]], threshold: 1 } }]);
    expect(out).toHaveLength(1);
    expect(out[0].enabled).toBe(true);
  });

  it("todas las teclas ofrecidas las acepta Rust, y los modificadores sueltos no", () => {
    for (const k of HOTKEY_KEYS) expect(hotkeyVkAllowed(k.vk), k.label).toBe(true);
    for (const vk of [0x01, 0x02, 0x10, 0x11, 0x12, 0x5b]) expect(hotkeyVkAllowed(vk)).toBe(false);
    expect(hotkeyLabel(HK)).toBe("Ctrl + Mayús + S");
  });
});
