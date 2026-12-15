import { describe, expect, it } from "vitest";
import { ZERO_EXPR, type FaceExpr } from "../../engine/faceExpr";
import { DEFAULT_FACE_THRESHOLDS } from "../../engine/faceEngine";
import { FACE_CALIB_STEPS, FaceCalibration, LEAD_MS, thresholdsFrom, type FaceCalibStepId } from "../faceCalibration";

const N: FaceExpr = { ...ZERO_EXPR, brows: 0.05, jawOpen: 0.05, smile: 0.05, pucker: 0.05, blinkL: 0.1, blinkR: 0.1 };
const rep = (e: Partial<FaceExpr>, n = 30): FaceExpr[] => Array.from({ length: n }, () => ({ ...N, ...e }));

describe("calibración de expresiones", () => {
  it("los umbrales quedan entre la cara sin querer (neutra y hablando) y el gesto", () => {
    const samples: Record<FaceCalibStepId, FaceExpr[]> = {
      neutral: rep({}),
      // al hablar la boca llega a 0,35
      talk: [...rep({ jawOpen: 0.35 }, 15), ...rep({ jawOpen: 0.1 }, 15)],
      smile: rep({ smile: 0.95 }),
      brows: rep({ brows: 0.55 }),
      jawOpen: rep({ jawOpen: 0.75 }),
      pucker: rep({ pucker: 0.99 }),
      eyes: [...rep({ blinkL: 0.8, blinkR: 0.7 }, 20), ...rep({}, 10)],
    };
    const r = thresholdsFrom(samples);
    expect(r.weak).toEqual([]);
    // boca: por encima de lo que se abre al hablar
    expect(r.levels.jawOpen.base).toBe(0.35);
    expect(r.thresholds.jawOpen.on).toBeGreaterThan(0.5);
    expect(r.thresholds.jawOpen.off).toBeGreaterThan(0.35);
    // sonrisa: 0,05 → 0,95
    expect(r.thresholds.smile.on).toBeCloseTo(0.55, 2);
    expect(r.thresholds.smile.off).toBeCloseTo(0.32, 2);
    // ojos: el más abierto de los dos cuenta
    expect(r.levels.eyes.peak).toBe(0.7);
    for (const k of ["smile", "brows", "jawOpen", "pucker", "eyes"] as const) {
      expect(r.thresholds[k].on).toBeGreaterThan(r.thresholds[k].off);
    }
  });

  it("un gesto que casi no se separa de la cara sin querer queda con el umbral de fábrica", () => {
    const samples: Record<FaceCalibStepId, FaceExpr[]> = {
      neutral: rep({ brows: 0.3 }),
      talk: rep({ brows: 0.35 }),
      smile: rep({ smile: 0.9 }),
      brows: rep({ brows: 0.42 }), // apenas se mueve
      jawOpen: rep({ jawOpen: 0.7 }),
      pucker: [], // salteado
      eyes: rep({ blinkL: 0.8, blinkR: 0.8 }),
    };
    const r = thresholdsFrom(samples);
    expect(r.weak).toEqual(["brows", "pucker"]);
    expect(r.thresholds.brows).toEqual(DEFAULT_FACE_THRESHOLDS.brows);
    expect(r.thresholds.pucker).toEqual(DEFAULT_FACE_THRESHOLDS.pucker);
  });

  it("recorre los pasos: espera a que se vea la cara, deja acomodarse y graba el tiempo de cada uno", () => {
    const c = new FaceCalibration();
    let t = 0;
    // sin cara no avanza
    for (let k = 0; k < 30; k++) c.frame(null, (t += 66));
    expect(c.view(t)).toMatchObject({ index: 0, noFace: true, progress: 0 });
    // tiempo para acomodarse: no graba
    for (let k = 0; k < Math.floor(LEAD_MS / 66) - 1; k++) c.frame(N, (t += 66));
    expect(c.view(t).recording).toBe(false);
    let result = null;
    for (let k = 0; k < 2000 && !result; k++) {
      const step = FACE_CALIB_STEPS[c.view(t).index].id;
      const e: Partial<FaceExpr> =
        step === "smile" ? { smile: 0.9 } : step === "jawOpen" ? { jawOpen: 0.7 } : step === "pucker" ? { pucker: 0.9 } : step === "brows" ? { brows: 0.6 } : step === "eyes" ? { blinkL: 0.8, blinkR: 0.8 } : {};
      result = c.frame({ ...N, ...e }, (t += 66));
    }
    expect(result).not.toBeNull();
    expect(c.done).toBe(true);
    expect(result!.weak).toEqual([]);
    // tarda la suma de los pasos más el tiempo para acomodarse en cada uno (sin la espera inicial)
    const expected = FACE_CALIB_STEPS.reduce((a, s) => a + s.ms + LEAD_MS, 0);
    expect(t - 30 * 66).toBeGreaterThan(expected * 0.95);
    expect(t - 30 * 66).toBeLessThan(expected * 1.15);
  });

  it("saltear un paso deja ese gesto con el umbral de fábrica", () => {
    const c = new FaceCalibration();
    let r = null;
    for (let k = 0; k < FACE_CALIB_STEPS.length; k++) r = c.skip();
    expect(r!.weak).toEqual(["smile", "brows", "jawOpen", "pucker", "eyes"]);
    expect(r!.thresholds).toEqual(DEFAULT_FACE_THRESHOLDS);
  });
});
