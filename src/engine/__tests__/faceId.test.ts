import { describe, expect, it } from "vitest";
import {
  AdminVote,
  ENROLL_SAMPLES,
  FaceEnrollment,
  faceBox,
  faceDistance,
  faceSignature,
  MATCH_MAX,
  pickFaceForHand,
  validTemplate,
  type FacePoint,
} from "../faceId";

// Cara sintética en 3D (unidades: distancia entre los ojos = 1; y hacia abajo, z hacia la cámara).
const BASE: Record<number, [number, number, number]> = {
  33: [-0.5, 0, 0],
  133: [-0.18, 0, 0.05],
  362: [0.18, 0, 0.05],
  263: [0.5, 0, 0],
  6: [0, -0.02, 0.1],
  168: [0, -0.12, 0.1],
  197: [0, 0.2, 0.18],
  1: [0, 0.55, 0.35],
  2: [0, 0.65, 0.25],
  98: [-0.17, 0.58, 0.15],
  327: [0.17, 0.58, 0.15],
  10: [0, -0.75, 0.05],
  234: [-0.85, 0.25, -0.4],
  454: [0.85, 0.25, -0.4],
  127: [-0.8, -0.05, -0.35],
  356: [0.8, -0.05, -0.35],
  172: [-0.65, 0.95, -0.3],
  397: [0.65, 0.95, -0.3],
  152: [0, 1.3, 0.1],
};
const NOSE = new Set([1, 2, 98, 327, 197]);
const JAW = new Set([172, 397, 152]);

interface Person {
  /** ancho de la cara (pómulos, sienes, mandíbula) */
  width: number;
  nose: number;
  jaw: number;
}
const ME: Person = { width: 1, nose: 1, jaw: 1 };
const OTHER: Person = { width: 1.1, nose: 0.9, jaw: 1.08 };

/** generador determinista para el ruido de los puntos */
function rng(seed: number) {
  let s = seed;
  return () => {
    s = (s * 1664525 + 1013904223) % 4294967296;
    return s / 4294967296 - 0.5;
  };
}

function face(
  p: Person,
  o: { cx?: number; cy?: number; scale?: number; yawDeg?: number; noise?: number; seed?: number } = {},
): FacePoint[] {
  const { cx = 0.5, cy = 0.4, scale = 0.1, yawDeg = 0, noise = 0.0012, seed = 1 } = o;
  const r = rng(seed);
  const yaw = (yawDeg * Math.PI) / 180;
  const pts: FacePoint[] = Array.from({ length: 478 }, () => ({ x: 0, y: 0, z: 0 }));
  for (const [k, [bx, by, bz]] of Object.entries(BASE)) {
    const i = Number(k);
    let x = bx;
    let y = by;
    const z = bz;
    if (Math.abs(bx) >= 0.6) x *= p.width;
    if (NOSE.has(i)) y *= p.nose;
    if (JAW.has(i)) y *= p.jaw;
    const xr = x * Math.cos(yaw) + z * Math.sin(yaw);
    const zr = -x * Math.sin(yaw) + z * Math.cos(yaw);
    pts[i] = { x: cx + scale * xr + noise * r(), y: cy + scale * y + noise * r(), z: scale * zr + noise * r() };
  }
  return pts;
}

function enroll(p: Person) {
  const e = new FaceEnrollment();
  for (let i = 0; i < ENROLL_SAMPLES; i++) {
    // en el registro la cabeza se mueve un poco
    const f = face(p, { seed: 100 + i, yawDeg: ((i % 7) - 3) * 2, scale: 0.09 + (i % 5) * 0.005 });
    expect(e.add(1, faceSignature(f, 1))).toBeNull();
  }
  const t = e.done(0);
  expect(t).not.toBeNull();
  return t!;
}

describe("firma de la cara", () => {
  it("no depende de la distancia a la cámara ni de la posición en la imagen", () => {
    const a = faceSignature(face(ME, { noise: 0 }), 1)!;
    const b = faceSignature(face(ME, { noise: 0, cx: 0.3, cy: 0.6, scale: 0.05 }), 1)!;
    for (let i = 0; i < a.length; i++) expect(b[i]).toBeCloseTo(a[i], 5);
  });

  it("sin la malla completa no hay firma", () => {
    expect(faceSignature(face(ME).slice(0, 100), 1)).toBeNull();
  });
});

describe("reconocimiento del admin", () => {
  const tpl = enroll(ME);

  it("la plantilla registrada es válida y una rota no", () => {
    expect(validTemplate(tpl)).toBe(true);
    expect(validTemplate(JSON.parse(JSON.stringify(tpl)))).toBe(true);
    expect(validTemplate({ ...tpl, mean: tpl.mean.slice(1) })).toBe(false);
    expect(validTemplate({ ...tpl, std: tpl.std.map(() => 0) })).toBe(false);
    expect(validTemplate(null)).toBe(false);
  });

  it("reconoce a la misma persona otro día, de otra distancia y con la cabeza algo girada", () => {
    for (const o of [{ seed: 7 }, { seed: 8, scale: 0.06 }, { seed: 9, yawDeg: 10 }, { seed: 10, yawDeg: -8, cx: 0.3 }]) {
      expect(faceDistance(faceSignature(face(ME, o), 1)!, tpl)).toBeLessThan(MATCH_MAX);
    }
  });

  it("no acepta a otra persona con otras proporciones", () => {
    for (const o of [{ seed: 7 }, { seed: 8, scale: 0.06 }, { seed: 9, yawDeg: 6 }]) {
      expect(faceDistance(faceSignature(face(OTHER, o), 1)!, tpl)).toBeGreaterThan(MATCH_MAX);
    }
  });

  it("el registro pide una sola cara de frente", () => {
    const e = new FaceEnrollment();
    expect(e.add(0, null)).toMatch(/No veo/);
    expect(e.add(2, null)).toMatch(/solo tu cara/);
    expect(e.add(1, null)).toMatch(/de frente/);
    expect(e.progress).toBe(0);
    expect(e.done(0)).toBeNull();
  });
});

describe("de quién es la mano", () => {
  it("elige la cara más cercana de costado, del mismo lado en la imagen espejada", () => {
    const left = faceBox(face(ME, { cx: 0.25 })); // espejada: queda a la derecha
    const right = faceBox(face(OTHER, { cx: 0.75 }));
    expect(left.cx).toBeGreaterThan(0.5);
    expect(pickFaceForHand([left, right], { x: 0.8, y: 0.6 })).toBe(0);
    expect(pickFaceForHand([left, right], { x: 0.2, y: 0.6 })).toBe(1);
  });

  it("una mano muy lejos de toda cara no es de nadie", () => {
    const f = faceBox(face(ME, { cx: 0.9, scale: 0.05 }));
    expect(pickFaceForHand([f], { x: 0.9, y: 0.5 })).toBe(-1);
  });
});

describe("votación del reclamo", () => {
  it("acepta con dos muestras parecidas al completar el reclamo, no antes", () => {
    const v = new AdminVote();
    v.add(1.0);
    v.add(1.3);
    expect(v.verdict(0.6, 0)).toBe("pending");
    expect(v.verdict(1, 100)).toBe("ok");
  });

  it("rechaza en cuanto tres muestras dicen que no es, sin esperar", () => {
    const v = new AdminVote();
    for (const d of [4, 5, 1]) v.add(d);
    expect(v.verdict(0.5, 0)).toBe("no");
  });

  it("una muestra rara no decide: manda la mediana", () => {
    const v = new AdminVote();
    for (const d of [1, 9, 1.2]) v.add(d);
    expect(v.verdict(1, 0)).toBe("ok");
  });

  it("sin cara para esa mano, rechaza", () => {
    const v = new AdminVote();
    for (let i = 0; i < 6; i++) v.add(null);
    expect(v.verdict(0.8, 0)).toBe("no");
  });

  it("completo el reclamo sin muestras suficientes, espera un rato y después rechaza", () => {
    const v = new AdminVote();
    v.add(1);
    expect(v.verdict(1, 0)).toBe("pending");
    expect(v.verdict(1, 1000)).toBe("pending");
    expect(v.verdict(1, 1600)).toBe("no");
  });
});
