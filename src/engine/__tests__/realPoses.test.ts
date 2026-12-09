import { describe, expect, it } from "vitest";
import { ruleLabel, toVec3, type RuleLabel } from "../../tracking/recorder";
import { computeFeatures } from "../features";
import type { Handedness } from "../types";
import realPoses from "./fixtures/real-poses.json";

/**
 * Las reglas contra manos reales: siete sesiones grabadas con el grabador de muestras en dos tandas
 * (distinta luz, distancia y las dos manos; en la segunda, apuntando con el pulgar apoyado sobre el
 * medio y una garra más apretada). Cada pose tiene un mínimo de cuadros bien leídos, y las poses que no
 * son clics casi nunca se leen como clic.
 */

interface RealSample {
  label: string;
  hand: Handedness | null;
  aspect: number;
  lm: number[];
}

const sessions = realPoses.sessions as { name: string; settings: { pinchClose: number; triggerClose: number; tipWeight: number }; samples: RealSample[] }[];

/** apuntar, pistola y gatillo solo difieren en el pulgar: en el modo normal son lo mismo */
const POINTING = new Set(["point", "pistol", "trigger"]);
const same = (want: string, got: RuleLabel) => got === want || (POINTING.has(want) && POINTING.has(got));

function read() {
  const out: { session: string; want: string; got: RuleLabel }[] = [];
  for (const s of sessions) {
    const th = { pinchClose: s.settings.pinchClose, triggerClose: s.settings.triggerClose };
    for (const x of s.samples) {
      const f = computeFeatures({ landmarks: toVec3(x.lm), world: null, aspect: x.aspect, handedness: x.hand }, s.settings.tipWeight);
      out.push({ session: s.name, want: x.label, got: f ? ruleLabel(f, th) : "other" });
    }
  }
  return out;
}

const rows = read();
const rate = (want: string, ok: (g: RuleLabel) => boolean) => {
  const r = rows.filter((x) => x.want === want);
  return r.filter((x) => ok(x.got)).length / r.length;
};

// mínimos por pose (todas las sesiones juntas), un poco por debajo de lo medido al ajustar las reglas
// (medido con las siete sesiones: open 1, fist 1, pinch 0,90, middleTap 0,93, ringTap 0,86, point 0,92,
// pistol 0,88, trigger 0,85, v 0,94, call 0,95, claw 0,83)
const MIN: Record<string, number> = {
  open: 0.95,
  fist: 0.95,
  pinch: 0.86,
  middleTap: 0.88,
  ringTap: 0.82,
  point: 0.88,
  pistol: 0.84,
  trigger: 0.8,
  v: 0.9,
  call: 0.9,
  claw: 0.78,
};

describe("reglas contra manos reales grabadas", () => {
  it("cada pose se lee bien en la mayoría de los cuadros", () => {
    const got = Object.fromEntries(Object.keys(MIN).map((p) => [p, Math.round(rate(p, (g) => same(p, g)) * 100) / 100]));
    for (const [p, min] of Object.entries(MIN)) expect(got[p], `${p}: ${JSON.stringify(got)}`).toBeGreaterThanOrEqual(min);
  });

  it("las poses que no son clic casi nunca se leen como clic", () => {
    const clicks = new Set<RuleLabel>(["pinch", "middleTap", "ringTap"]);
    for (const p of ["open", "fist", "point", "pistol", "v", "call", "claw"]) {
      expect(rate(p, (g) => clicks.has(g)), p).toBeLessThanOrEqual(0.05);
    }
    // y un clic no se confunde con otro
    expect(rate("middleTap", (g) => g === "ringTap" || g === "pinch")).toBeLessThanOrEqual(0.08);
    expect(rate("ringTap", (g) => g === "middleTap" || g === "pinch")).toBeLessThanOrEqual(0.1);
    expect(rate("pinch", (g) => g === "middleTap" || g === "ringTap")).toBeLessThanOrEqual(0.05);
  });
});
