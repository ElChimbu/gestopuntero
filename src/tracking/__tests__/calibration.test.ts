import { describe, expect, it } from "vitest";
import { CornerCalibrator, DWELL_MS } from "../calibration";

/** sostiene el punto con un temblor de ±amp alrededor de p, durante ms */
function holdShaky(c: CornerCalibrator, p: { x: number; y: number }, amp: number, t0: number, ms: number) {
  let res = null;
  for (let t = t0, i = 0; t <= t0 + ms; t += 66, i++) {
    const r = c.frame({ x: p.x + (i % 2 ? amp : -amp), y: p.y }, null, t);
    if (r) res = r;
  }
  return res;
}
import { BG_TEST_MIN_SEC, evaluateBackground, HiddenSession } from "../background";
import type { WorkerStats } from "../protocol";

/** Mantiene el punto quieto `ms` milisegundos a 30 fps. */
function hold(c: CornerCalibrator, p: { x: number; y: number }, t0: number, ms: number, palm = 0.2) {
  let res = null;
  let t = t0;
  for (; t <= t0 + ms; t += 33) {
    res = c.frame(p, palm, t) ?? res;
  }
  return { res, t };
}

describe("calibración por dos esquinas", () => {
  it("dos esquinas quietas guardan el rectángulo y la mediana de la palma", () => {
    const c = new CornerCalibrator();
    c.start("sofa");
    expect(c.view().calibPhase).toBe("corner1");
    let { res, t } = hold(c, { x: 0.3, y: 0.25 }, 0, DWELL_MS + 50, 0.1);
    expect(res).toBeNull();
    expect(c.view().calibPhase).toBe("corner2");
    ({ res } = hold(c, { x: 0.7, y: 0.7 }, t + 100, DWELL_MS + 50, 0.12));
    expect(res).not.toBeNull();
    expect(res!.target).toBe("sofa");
    expect(res!.rect.left).toBeCloseTo(0.3, 2);
    expect(res!.rect.bottom).toBeCloseTo(0.7, 2);
    expect(res!.palm).toBeGreaterThanOrEqual(0.1);
    expect(res!.palm).toBeLessThanOrEqual(0.12);
    expect(c.view().calibPhase).toBe("done");
    expect(c.active).toBe(false);
  });

  it("moverse reinicia la espera; perder la mano también", () => {
    const c = new CornerCalibrator();
    c.start("desk");
    hold(c, { x: 0.3, y: 0.3 }, 0, DWELL_MS * 0.8);
    expect(c.view().calibProgress).toBeGreaterThan(0.5);
    c.frame({ x: 0.4, y: 0.3 }, 0.2, DWELL_MS);
    expect(c.view().calibProgress).toBe(0);
    hold(c, { x: 0.4, y: 0.3 }, DWELL_MS + 33, DWELL_MS * 0.5);
    c.frame(null, null, DWELL_MS * 2);
    expect(c.view().calibProgress).toBe(0);
    expect(c.view().calibPhase).toBe("corner1");
  });

  it("esquinas muy cerca vuelven a la primera", () => {
    const c = new CornerCalibrator();
    c.start("desk");
    c.capture({ x: 0.4, y: 0.4 });
    expect(c.capture({ x: 0.45, y: 0.6 })).toBeNull();
    expect(c.view().calibPhase).toBe("corner1");
    expect(c.view().calibMessage).toMatch(/muy cerca/);
  });

  it("la segunda esquina no cuenta si sigue sobre la primera", () => {
    const c = new CornerCalibrator();
    c.start("desk");
    c.capture({ x: 0.3, y: 0.3 });
    const { res } = hold(c, { x: 0.32, y: 0.31 }, 0, DWELL_MS * 2);
    expect(res).toBeNull();
    expect(c.view().calibPhase).toBe("corner2");
  });

  it("cancelar deja todo en reposo y no guarda", () => {
    const c = new CornerCalibrator();
    c.start("desk");
    c.capture({ x: 0.3, y: 0.3 });
    c.cancel();
    expect(c.view().calibPhase).toBe("idle");
    expect(c.frame({ x: 0.8, y: 0.8 }, 0.2, 0)).toBeNull();
  });
});

function stat(fps: number, enabled = true): WorkerStats {
  return { type: "stats", fps, cameraFps: 30, dropped: 0, procMs: 40, visible: false, enabled, idle: false, luma: 120, dozing: false, twoMode: false };
}

describe("calibración del alcance de la cabeza", () => {
  it("con la cara tolera más temblor que con la mano, y guarda el área", () => {
    // ±0,012 entre cuadros = 0,024 de salto: la mano no lo da por quieto, la cabeza sí
    const hand = new CornerCalibrator();
    hand.start("desk");
    expect(holdShaky(hand, { x: 0.3, y: 0.38 }, 0.012, 0, DWELL_MS * 2)).toBeNull();
    expect(hand.view().calibPhase).toBe("corner1");

    const face = new CornerCalibrator();
    face.start("desk", true);
    expect(face.forFace).toBe(true);
    expect(face.view().calibMessage).toMatch(/nariz/);
    holdShaky(face, { x: 0.3, y: 0.38 }, 0.012, 0, DWELL_MS + 200);
    expect(face.view().calibPhase).toBe("corner2");
    const res = holdShaky(face, { x: 0.7, y: 0.62 }, 0.012, 5000, DWELL_MS + 200);
    expect(res?.rect.left).toBeCloseTo(0.3, 1);
    expect(res?.rect.right).toBeCloseTo(0.7, 1);
    expect(face.view().calibMessage).toMatch(/cabeza/);
  });
});

describe("prueba de segundo plano", () => {
  it("aprueba con buen ritmo durante más de un minuto", () => {
    const s = new HiddenSession(0, true);
    for (let i = 0; i < 70; i++) s.add(stat(i === 0 ? 5 : 25));
    const r = evaluateBackground(s, 70_000, 28);
    expect(r.passed).toBe(true);
    expect(r.minFps).toBe(25); // el primer segundo parcial no cuenta
  });

  it("no aprueba si faltó tiempo, si el control estaba en pausa o si llegan pocos lotes a Windows", () => {
    const short = new HiddenSession(0, true);
    for (let i = 0; i < 20; i++) short.add(stat(25));
    expect(evaluateBackground(short, (BG_TEST_MIN_SEC - 10) * 1000, 28).passed).toBe(false);

    const paused = new HiddenSession(0, false);
    for (let i = 0; i < 70; i++) paused.add(stat(0, false));
    expect(evaluateBackground(paused, 70_000, null).note).toMatch(/pausa/);

    const slowRust = new HiddenSession(0, true);
    for (let i = 0; i < 70; i++) slowRust.add(stat(25));
    expect(evaluateBackground(slowRust, 70_000, 3).passed).toBe(false);
  });
});
