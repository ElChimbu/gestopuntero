import { describe, expect, it } from "vitest";
import { ZERO_EXPR, exprFromBlendshapes, headAngles, headRoll, type FaceReading } from "../../engine/faceExpr";
import { FaceProbeStats, PROBE_MEASURE_MS, PROBE_WARMUP_MS, probeLogLine, probeVerdict } from "../faceProbe";

/** matriz 4×4 por columnas con giro (y) e inclinación (x), en grados: R = Ry·Rx */
function matrix(yawDeg: number, pitchDeg: number): number[] {
  const y = (yawDeg * Math.PI) / 180;
  const x = (pitchDeg * Math.PI) / 180;
  const [cy, sy, cx, sx] = [Math.cos(y), Math.sin(y), Math.cos(x), Math.sin(x)];
  // Ry·Rx (filas)
  const R = [
    [cy, sy * sx, sy * cx],
    [0, cx, -sx],
    [-sy, cy * sx, cy * cx],
  ];
  const m = new Array(16).fill(0);
  for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) m[c * 4 + r] = R[r][c];
  m[15] = 1;
  return m;
}

const reading = (over: Partial<FaceReading["expr"]> = {}, yaw: number | null = 0, pitch: number | null = 0): FaceReading => ({
  expr: { ...ZERO_EXPR, ...over },
  yaw,
  pitch,
});

describe("lectura de la cara", () => {
  it("toma las expresiones de los blendshapes de MediaPipe", () => {
    const e = exprFromBlendshapes([
      { categoryName: "_neutral", score: 0.1 },
      { categoryName: "browInnerUp", score: 0.8 },
      { categoryName: "browOuterUpLeft", score: 0.6 },
      { categoryName: "browOuterUpRight", score: 0.4 },
      { categoryName: "jawOpen", score: 0.5 },
      { categoryName: "mouthSmileLeft", score: 0.2 },
      { categoryName: "mouthSmileRight", score: 0.7 },
      { categoryName: "mouthPucker", score: 0.3 },
      { categoryName: "eyeBlinkLeft", score: 0.9 },
      { categoryName: "eyeBlinkRight", score: 1.2 }, // fuera de rango: se recorta
    ]);
    expect(e.brows).toBeCloseTo(0.65);
    expect(e.jawOpen).toBe(0.5);
    expect(e.smile).toBe(0.7);
    expect(e.pucker).toBe(0.3);
    expect(e.blinkL).toBe(0.9);
    expect(e.blinkR).toBe(1);
    // sin categorías todo queda en 0
    expect(Object.values(exprFromBlendshapes([])).every((v) => v === 0)).toBe(true);
  });

  it("expresiones para el espejo de los gestos de manos: guiño, cachetes, boca de costado, nariz y ceño", () => {
    const e = exprFromBlendshapes([
      { categoryName: "eyeBlinkLeft", score: 0.85 },
      { categoryName: "eyeBlinkRight", score: 0.15 },
      { categoryName: "cheekPuff", score: 0.6 },
      { categoryName: "mouthLeft", score: 0.4 },
      { categoryName: "mouthRight", score: 0.05 },
      { categoryName: "noseSneerLeft", score: 0.5 },
      { categoryName: "noseSneerRight", score: 0.3 },
      { categoryName: "browDownLeft", score: 0.7 },
      { categoryName: "browDownRight", score: 0.5 },
    ]);
    // guiño = cuánto más cerrado está un ojo que el otro: cerrar los dos no es guiño
    expect(e.winkL).toBeCloseTo(0.7);
    expect(e.winkR).toBe(0);
    expect(exprFromBlendshapes([
      { categoryName: "eyeBlinkLeft", score: 0.9 },
      { categoryName: "eyeBlinkRight", score: 0.85 },
    ]).winkL).toBeLessThan(0.1);
    expect(e.cheekPuff).toBe(0.6);
    expect(e.mouthL).toBe(0.4);
    expect(e.mouthR).toBe(0.05);
    expect(e.sneer).toBeCloseTo(0.4);
    expect(e.frown).toBeCloseTo(0.6);
  });

  it("inclinar la cabeza hacia tu hombro derecho da positivo, hacia el izquierdo negativo", () => {
    // tu ojo derecho (33) a la izquierda de la imagen, el izquierdo (263) a la derecha
    const eyes = (ry: number, ly: number) => {
      const lm = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
      lm[33] = { x: 0.45, y: ry, z: 0 };
      lm[263] = { x: 0.55, y: ly, z: 0 };
      return lm;
    };
    expect(headRoll(eyes(0.5, 0.5), 4 / 3)).toBeCloseTo(0, 5);
    expect(headRoll(eyes(0.53, 0.47), 4 / 3)!).toBeGreaterThan(20); // tu ojo derecho bajó
    expect(headRoll(eyes(0.47, 0.53), 4 / 3)!).toBeLessThan(-20);
    expect(headRoll(eyes(0.5, 0.5).slice(0, 100), 4 / 3)).toBeNull();
  });

  it("saca giro e inclinación de la matriz de la cabeza", () => {
    const a = headAngles(matrix(20, -10))!;
    expect(a.yaw).toBeCloseTo(20, 1);
    expect(a.pitch).toBeCloseTo(-10, 1);
    expect(headAngles(matrix(0, 0))).toEqual({ yaw: 0, pitch: 0 });
    expect(headAngles(null)).toBeNull();
    expect(headAngles([1, 2, 3])).toBeNull();
  });
});

describe("prueba del modo cara", () => {
  it("descarta el calentamiento, mide el tiempo de la prueba y resume", () => {
    const s = new FaceProbeStats(0);
    // calentamiento: lento y no cuenta
    for (let t = 0; t < PROBE_WARMUP_MS; t += 70) s.add(t, 300, reading());
    expect(s.warmingUp).toBe(true);
    expect(s.progress(PROBE_WARMUP_MS - 1)).toBe(0);
    let i = 0;
    for (let t = PROBE_WARMUP_MS; t <= PROBE_WARMUP_MS + PROBE_MEASURE_MS + 500; t += 70, i++) {
      // 1 de cada 10 cuadros sin cara y 1 de cada 8 lento; las cejas suben una vez
      s.add(t, i % 8 === 0 ? 90 : 50, i % 10 === 9 ? null : reading({ brows: i === 40 ? 0.8 : 0.1 }, (i % 20) - 10, 5));
    }
    expect(s.done(PROBE_WARMUP_MS + PROBE_MEASURE_MS)).toBe(true);
    const r = s.summary(60);
    const expected = PROBE_MEASURE_MS / 70;
    expect(r.frames).toBeGreaterThan(expected - 5);
    expect(r.frames).toBeLessThan(expected + 5);
    expect(r.medianMs).toBe(50);
    expect(r.p90Ms).toBe(90);
    expect(r.fps).toBeCloseTo(1000 / 70, 0);
    expect(r.facePct).toBe(90);
    expect(r.peak.brows).toBe(0.8);
    expect(r.yawRange).toEqual([-10, 8]); // los cuadros de 9° son los que no tienen cara
    expect(r.pitchRange).toEqual([5, 5]);
    expect(r.handMs).toBe(60);
    expect(r.verdict).toBe("ok");
    expect(probeLogLine(r)).toMatch(/^prueba del modo cara: 50 ms mediana/);
  });

  it("el veredicto compara con el presupuesto de 13 cuadros por segundo y con las manos", () => {
    expect(probeVerdict(60, 14, 70)).toBe("ok");
    // más lento que las manos pero dentro del presupuesto
    expect(probeVerdict(75, 13, 40)).toBe("ok");
    // las manos ya tardan 90 ms en esta PC: la cara puede tardar un poco más
    expect(probeVerdict(100, 11.5, 90)).toBe("ok");
    expect(probeVerdict(100, 9, 60)).toBe("tight");
    expect(probeVerdict(200, 5, 60)).toBe("slow");
    expect(probeVerdict(60, 14, null)).toBe("ok");
    // pocos cuadros aunque el modelo sea rápido (la cámara o la PC no dan): no es «ok»
    expect(probeVerdict(40, 8, 40)).toBe("tight");
  });

  it("sin cuadros medidos el resumen queda en cero y no rompe", () => {
    const r = new FaceProbeStats(0).summary(null);
    expect(r).toMatchObject({ frames: 0, medianMs: 0, fps: 0, facePct: 0, yawRange: null, handMs: null });
  });

  it("simulando una PC sin placa no se compara con las manos: vale solo el presupuesto", () => {
    const run = (ms: number) => {
      const s = new FaceProbeStats(0);
      for (let t = PROBE_WARMUP_MS; t <= PROBE_WARMUP_MS + PROBE_MEASURE_MS; t += 70) s.add(t, ms, reading());
      return s;
    };
    // 85 ms: con las manos a 80 ms (en la placa) pasaría; en la CPU, contra 77 ms, no
    expect(run(85).summary(80, "GPU").verdict).toBe("ok");
    const sim = run(85).summary(80, "CPU", true);
    expect(sim.handMs).toBeNull();
    expect(sim.verdict).toBe("tight");
    expect(sim).toMatchObject({ delegate: "CPU", simulated: true });
    expect(probeLogLine(sim)).toMatch(/^prueba del modo cara \(simulando PC sin placa de video\): 85 ms mediana.*en CPU, manos sin dato/);
    expect(run(40).summary(7, "CPU", true).verdict).toBe("ok");
  });
});
