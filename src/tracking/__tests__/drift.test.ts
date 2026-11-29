import { describe, expect, it } from "vitest";
import { DriftMonitor } from "../drift";

const RECT = { left: 0.3, right: 0.7, top: 0.3, bottom: 0.7 };

/** Alimenta `seconds` de uso con la mano recorriendo [x0,x1]×[y0,y1] (como al usar toda la pantalla). */
function use(m: DriftMonitor, seconds: number, x0: number, x1: number, y0 = 0.3, y1 = 0.7, t0 = 0) {
  let out = null;
  let t = t0;
  for (let i = 0; t < t0 + seconds * 1000; i++, t += 33) {
    const kx = (Math.sin(i * 0.071) + 1) / 2;
    const ky = (Math.sin(i * 0.053 + 1) + 1) / 2;
    out = m.feed({ x: x0 + (x1 - x0) * kx, y: y0 + (y1 - y0) * ky }, RECT, t) ?? out;
  }
  return { out, t };
}

describe("recalibración automática", () => {
  it("si la mano se corre a la izquierda y no llega a la derecha, corre el área", () => {
    const m = new DriftMonitor();
    const { out } = use(m, 40, 0.22, 0.6); // la cámara se movió: todo quedó 0,08 a la izquierda
    expect(out).not.toBeNull();
    expect(out!.dx).toBeLessThan(-0.05);
    expect(out!.dx).toBeGreaterThan(-0.12);
    expect(out!.dy).toBe(0);
    expect(out!.rect.right - out!.rect.left).toBeCloseTo(0.4, 5); // mismo tamaño
    expect(out!.reason).toMatch(/izquierda/);
  });

  it("usar toda el área (o una parte) no cambia nada", () => {
    const m = new DriftMonitor();
    expect(use(m, 60, 0.3, 0.7).out).toBeNull();
    const m2 = new DriftMonitor();
    expect(use(m2, 60, 0.32, 0.5).out).toBeNull(); // trabajar solo en la mitad izquierda
  });

  it("si la mano se sale por los dos lados el área es chica, no está corrida: no se toca", () => {
    const m = new DriftMonitor();
    expect(use(m, 60, 0.2, 0.8).out).toBeNull();
  });

  it("hacen falta unos 15 s de uso y después espera un minuto antes de volver a ajustar", () => {
    const m = new DriftMonitor();
    expect(use(m, 8, 0.22, 0.6).out).toBeNull();
    const first = use(m, 25, 0.22, 0.6, 0.3, 0.7, 8_000);
    expect(first.out).not.toBeNull();
    expect(use(m, 40, 0.22, 0.6, 0.3, 0.7, first.t).out).toBeNull(); // en espera
  });

  it("el área corrida no sale de la imagen", () => {
    const m = new DriftMonitor();
    const edge = { left: 0.02, right: 0.42, top: 0.3, bottom: 0.7 };
    let out = null;
    for (let t = 0, i = 0; t < 40_000; t += 33, i++) {
      const k = (Math.sin(i * 0.07) + 1) / 2;
      out = m.feed({ x: -0.06 + 0.36 * k, y: 0.5 }, edge, t) ?? out;
    }
    if (out) expect(out.rect.left).toBeGreaterThanOrEqual(0);
  });
});

describe("recalibración automática: falsos positivos", () => {
  it("la mano quieta abajo 40 s (apoyada, con temblor) no recalibra", () => {
    const m = new DriftMonitor();
    let out = null;
    for (let t = 0, i = 0; t < 40_000; t += 33, i++) {
      // fuera del área por abajo, con un temblor chico de la detección
      out = m.feed({ x: 0.5 + 0.002 * Math.sin(i * 1.7), y: 0.8 + 0.002 * Math.cos(i * 1.3) }, RECT, t) ?? out;
    }
    expect(out).toBeNull();
  });

  it("moverse solo cerca de un borde (sin recorrer el área) no recalibra", () => {
    const m = new DriftMonitor();
    // la mano va y viene rápido pero siempre en una franja abajo, fuera del área
    expect(use(m, 40, 0.35, 0.65, 0.74, 0.78).out).toBeNull();
  });

  it("uso real desplazado hacia abajo sí recalibra, aunque haya pausas quietas", () => {
    const m = new DriftMonitor();
    let out = null;
    let t = 0;
    for (let round = 0; round < 6 && !out; round++) {
      out = use(m, 6, 0.3, 0.7, 0.38, 0.78, t).out ?? out; // la cámara se movió: todo 0,08 más abajo
      t += 6000;
      for (const end = t + 3000; t < end && !out; t += 33) out = m.feed({ x: 0.5, y: 0.6 }, RECT, t); // pausa
    }
    expect(out).not.toBeNull();
    expect(out!.dy).toBeGreaterThan(0.05);
    expect(out!.dx).toBe(0);
  });

  it("las muestras viejas salen de la ventana de ~30 s", () => {
    const m = new DriftMonitor();
    use(m, 12, 0.22, 0.6); // uso desplazado, insuficiente
    // 25 s después (mano fuera de vista) lo primero ya salió de la ventana: 12 s más no alcanzan
    expect(use(m, 12, 0.22, 0.6, 0.3, 0.7, 37_000).out).toBeNull();
    expect(use(m, 12, 0.22, 0.6, 0.3, 0.7, 49_000).out).not.toBeNull(); // con uso seguido, sí
  });
});
