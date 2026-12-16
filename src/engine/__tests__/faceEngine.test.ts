import { describe, expect, it } from "vitest";
import { ZERO_EXPR, facePointer, type FaceExpr, type FacePoint3, type FaceReading } from "../faceExpr";
import { DEFAULT_FACE_RECT, EYES_HOLD_MS, EyesToggle, FaceEngine, HOLD_MS, LOST_MS, RISE_MAX_MS } from "../faceEngine";
import type { Action } from "../types";

// ── cara sintética: puntos 3D con la cara de frente, girados y proyectados como la cámara ──
// Coordenadas de cámara: x a la derecha de la IMAGEN (tu izquierda), y hacia abajo, z hacia atrás
// (MediaPipe: más chico = más cerca). La imagen no está espejada.
const MODEL: Record<number, [number, number, number]> = {
  33: [-0.5, 0, 0], // comisura de tu ojo derecho: a la izquierda de la imagen
  263: [0.5, 0, 0],
  234: [-0.75, 0.1, 0.5], // bordes de la cara, más atrás que los ojos
  454: [0.75, 0.1, 0.5],
  1: [0, 0.42, -0.6], // punta de la nariz, hacia la cámara
  4: [0, 0.36, -0.55],
};

/**
 * @param yaw grados hacia TU derecha (la nariz va a la izquierda de la imagen)
 * @param pitch grados hacia abajo
 * @param shift corrimiento de toda la cabeza en la imagen
 */
function face(yaw = 0, pitch = 0, shift = { x: 0, y: 0 }, scale = 0.12): FacePoint3[] {
  const a = (yaw * Math.PI) / 180;
  const b = (pitch * Math.PI) / 180;
  const pts: FacePoint3[] = Array.from({ length: 478 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  for (const [k, [x0, y0, z0]] of Object.entries(MODEL)) {
    // girar a tu derecha: lo que mira a la cámara (z < 0) se va a la izquierda de la imagen (x < 0)
    const x1 = x0 * Math.cos(a) + z0 * Math.sin(a);
    const z1 = -x0 * Math.sin(a) + z0 * Math.cos(a);
    // bajar la cabeza: lo que mira a la cámara se va hacia abajo (y > 0)
    const y2 = y0 * Math.cos(b) - z1 * Math.sin(b);
    const z2 = y0 * Math.sin(b) + z1 * Math.cos(b);
    // a 4:3, x se normaliza con el ancho (más grande que el alto)
    pts[Number(k)] = { x: 0.5 + shift.x + (x1 * scale) / (4 / 3), y: 0.5 + shift.y + y2 * scale, z: (z2 * scale) / (4 / 3) };
  }
  return pts;
}

const ASPECT = 4 / 3;
const NEUTRAL: FaceExpr = { ...ZERO_EXPR, brows: 0.05, jawOpen: 0.05, smile: 0.05, pucker: 0.05, blinkL: 0.05, blinkR: 0.05 };

describe("puntero de la cabeza", () => {
  it("crece al girar a tu derecha y al bajar la cabeza", () => {
    const c = facePointer(face(), ASPECT)!;
    expect(c.x).toBeCloseTo(0.5, 2);
    expect(Math.abs(c.y - 0.5)).toBeLessThan(0.05);
    expect(facePointer(face(15), ASPECT)!.x).toBeGreaterThan(c.x + 0.1);
    expect(facePointer(face(-15), ASPECT)!.x).toBeLessThan(c.x - 0.1);
    expect(facePointer(face(0, 12), ASPECT)!.y).toBeGreaterThan(c.y + 0.05);
    expect(facePointer(face(0, -12), ASPECT)!.y).toBeLessThan(c.y - 0.05);
  });

  it("mover la cabeza de lugar o acercarse no mueve el puntero (solo girarla)", () => {
    const c = facePointer(face(), ASPECT)!;
    const moved = facePointer(face(0, 0, { x: 0.2, y: -0.1 }), ASPECT)!;
    const near = facePointer(face(0, 0, { x: 0, y: 0 }, 0.2), ASPECT)!;
    for (const p of [moved, near]) {
      expect(p.x).toBeCloseTo(c.x, 3);
      expect(p.y).toBeCloseTo(c.y, 3);
    }
  });

  it("sin la malla completa no hay puntero", () => {
    expect(facePointer(face().slice(0, 300), ASPECT)).toBeNull();
  });
});

class Run {
  t = 0;
  log: Action[] = [];
  readonly e: FaceEngine;
  constructor(cfg: ConstructorParameters<typeof FaceEngine>[0] = {}) {
    this.e = new FaceEngine({ smoothing: 0, ...cfg });
    this.e.setEnabled(true);
  }
  /** n cuadros a 15 fps con la cabeza en `yaw` y la expresión dada */
  go(n: number, expr: Partial<FaceExpr> = {}, yaw = 0, pitch = 0): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += 66;
      const r: FaceReading = {
        expr: { ...NEUTRAL, ...expr },
        yaw: null,
        pitch: null,
        pointer: facePointer(face(yaw, pitch), ASPECT),
      };
      out.push(...this.e.update(r, this.t).actions);
    }
    this.log.push(...out);
    return out;
  }
  lose(ms: number): Action[] {
    const out: Action[] = [];
    for (let k = 0; k < ms; k += 66) {
      this.t += 66;
      out.push(...this.e.update(null, this.t).actions);
    }
    this.log.push(...out);
    return out;
  }
}

const count = (a: Action[], type: Action["type"]) => a.filter((x) => x.type === type).length;
const lastMove = (a: Action[]) => a.filter((x) => x.type === "move").at(-1) as Extract<Action, { type: "move" }> | undefined;

describe("motor del modo cara", () => {
  it("girar la cabeza mueve el cursor hacia ese lado", () => {
    const r = new Run();
    r.go(10);
    const center = lastMove(r.log)!;
    expect(center.x).toBeCloseTo(0.5, 1);
    const right = lastMove(r.go(15, {}, 12))!;
    expect(right.x).toBeGreaterThan(center.x + 0.2);
    const down = lastMove(r.go(15, {}, 0, 8))!;
    expect(down.y).toBeGreaterThan(center.y + 0.1);
  });

  it("una sonrisa sostenida hace un clic donde estaba el cursor antes de sonreír", () => {
    const r = new Run();
    r.go(15, {}, 6);
    const before = lastMove(r.log)!;
    // al sonreír la cara se corre un poco: el cursor no la sigue
    r.go(2, { smile: 0.45 }, 8);
    r.go(Math.ceil(HOLD_MS.click / 66) + 1, { smile: 0.9 }, 8);
    expect(count(r.log, "leftDown")).toBe(1);
    expect(count(r.log, "leftUp")).toBe(1);
    const down = r.log.find((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>;
    expect(Math.abs(down.x - before.x)).toBeLessThan(0.002);
    // sostenerla no repite el clic; relajar y volver a sonreír, sí
    r.go(10, { smile: 0.9 }, 8);
    expect(count(r.log, "leftDown")).toBe(1);
    r.go(3, { smile: 0.1 }, 8);
    r.go(5, { smile: 0.9 }, 8);
    expect(count(r.log, "leftDown")).toBe(2);
  });

  it("una sonrisa breve no hace clic", () => {
    const r = new Run();
    r.go(10);
    r.go(2, { smile: 0.9 });
    r.go(5, { smile: 0.1 });
    expect(count(r.log, "leftDown")).toBe(0);
  });

  it("cejas arriba = clic derecho; apagado no hace nada", () => {
    const r = new Run();
    r.go(10);
    r.go(6, { brows: 0.7 });
    expect(count(r.log, "rightClick")).toBe(1);
    const off = new Run({ rightClick: false });
    off.go(10);
    off.go(10, { brows: 0.7 });
    expect(off.log.some((a) => a.type === "rightClick" || a.type === "leftDown")).toBe(false);
  });

  it("boca abierta sostenida aprieta y arrastra; cerrarla suelta", () => {
    const r = new Run();
    r.go(10);
    r.go(8, { jawOpen: 0.7 });
    expect(count(r.log, "leftDown")).toBe(1);
    expect(r.e.isButtonDown).toBe(true);
    // girando la cabeza de a poco con la boca abierta: el cursor arrastra
    const moves: Action[] = [];
    for (let k = 1; k <= 12; k++) moves.push(...r.go(1, { jawOpen: 0.7 }, k));
    expect(count(moves, "move")).toBeGreaterThan(8);
    r.go(2, { jawOpen: 0.1 }, 12);
    expect(count(r.log, "leftUp")).toBe(1);
    expect(r.e.isButtonDown).toBe(false);
  });

  it("hablando (la boca se abre y se cierra seguido) no arrastra", () => {
    const r = new Run();
    r.go(10);
    for (let k = 0; k < 6; k++) {
      r.go(2, { jawOpen: 0.6 });
      r.go(2, { jawOpen: 0.1 });
    }
    // una vocal larga en medio de la charla
    r.go(8, { jawOpen: 0.6 });
    expect(count(r.log, "leftDown")).toBe(0);
  });

  it("perder la cara con el botón apretado lo suelta", () => {
    const r = new Run();
    r.go(10);
    r.go(8, { jawOpen: 0.7 });
    expect(r.e.isButtonDown).toBe(true);
    r.lose(LOST_MS + 100);
    expect(count(r.log, "leftUp")).toBe(1);
    expect(r.e.isButtonDown).toBe(false);
  });

  it("pausar o apagar el arrastre en pleno gesto suelta el botón", () => {
    const r = new Run();
    r.go(10);
    r.go(8, { jawOpen: 0.7 });
    expect(r.e.setEnabled(false)).toEqual([{ type: "leftUp" }]);
    const s = new Run();
    s.go(10);
    s.go(8, { jawOpen: 0.7 });
    expect(s.e.setConfig({ drag: false })).toEqual([{ type: "leftUp" }]);
  });

  it("beso + bajar la cabeza baja la página; subirla la sube; el cursor no se mueve", () => {
    const r = new Run();
    r.go(10);
    r.go(6, { pucker: 0.8 });
    const down = r.go(20, { pucker: 0.8 }, 0, 10);
    const d = down.filter((a) => a.type === "scroll") as Extract<Action, { type: "scroll" }>[];
    expect(d.length).toBeGreaterThan(0);
    expect(d.every((a) => a.delta < 0)).toBe(true);
    expect(count(down, "move")).toBe(0);
    const up = r.go(20, { pucker: 0.8 }, 0, -10).filter((a) => a.type === "scroll") as Extract<Action, { type: "scroll" }>[];
    expect(up.some((a) => a.delta > 0)).toBe(true);
    // relajar termina el scroll y el cursor vuelve a seguir la cabeza
    r.go(3, { pucker: 0.1 }, 0, 0);
    expect(count(r.go(10, {}, 10), "move")).toBeGreaterThan(0);
  });

  it("una expresión que se queda a medio camino (cara en reposo) congela el cursor solo un momento", () => {
    const r = new Run();
    r.go(10);
    // cejas en reposo apenas arriba del umbral de suelta (0,22), sin llegar al gesto (0,4)
    const early = r.go(Math.floor(RISE_MAX_MS / 66) - 1, { brows: 0.3 }, 10);
    expect(count(early, "move")).toBe(0);
    const later = r.go(10, { brows: 0.3 }, 12);
    expect(count(later, "move")).toBeGreaterThan(0);
    expect(r.log.some((a) => a.type === "rightClick")).toBe(false);
  });

  it("hablando el cursor sigue a la cabeza", () => {
    const r = new Run();
    r.go(10);
    const moves: Action[] = [];
    for (let k = 0; k < 8; k++) {
      moves.push(...r.go(2, { jawOpen: 0.4 }, k + 1));
      moves.push(...r.go(2, { jawOpen: 0.1 }, k + 1.5));
    }
    // después de los dos primeros movimientos de boca ya cuenta como hablar: la boca no congela
    expect(count(moves.slice(-20), "move")).toBeGreaterThan(4);
  });

  it("después de un clic, sostener la sonrisa no hace otro clic pero el cursor vuelve a moverse", () => {
    const r = new Run();
    r.go(10);
    r.go(Math.ceil(HOLD_MS.click / 66) + 1, { smile: 0.9 });
    expect(count(r.log, "leftDown")).toBe(1);
    const held = r.go(30, { smile: 0.9 }, 10);
    expect(count(held, "move")).toBeGreaterThan(0);
    expect(count(r.log, "leftDown")).toBe(1);
  });

  it("en pausa no hay acciones", () => {
    const r = new Run();
    r.e.setEnabled(false);
    r.go(10, { smile: 0.9 }, 10);
    expect(r.log).toEqual([]);
  });

  it("el área calibrada manda: la misma cabeza con un área más chica llega más lejos", () => {
    const wide = new Run();
    const narrow = new Run({ rect: { left: 0.4, right: 0.6, top: 0.45, bottom: 0.55 } });
    const xw = lastMove(wide.go(15, {}, 8))!.x;
    const xn = lastMove(narrow.go(15, {}, 8))!.x;
    expect(DEFAULT_FACE_RECT.right - DEFAULT_FACE_RECT.left).toBeGreaterThan(0.2);
    expect(xn).toBeGreaterThan(xw);
  });
});

describe("ojos cerrados: pausa", () => {
  const th = { on: 0.5, off: 0.3 };
  const closed = { ...NEUTRAL, blinkL: 0.8, blinkR: 0.75 };
  it("dos segundos con los dos ojos cerrados alterna, una sola vez", () => {
    const e = new EyesToggle();
    let toggles = 0;
    for (let t = 0; t <= EYES_HOLD_MS + 1000; t += 66) if (e.update(closed, th, t).toggle) toggles++;
    expect(toggles).toBe(1);
    // abrir y volver a cerrar alterna de nuevo
    e.update(NEUTRAL, th, 4000);
    for (let t = 4100; t <= 4100 + EYES_HOLD_MS + 100; t += 66) if (e.update(closed, th, t).toggle) toggles++;
    expect(toggles).toBe(2);
  });

  it("parpadear o guiñar no alterna", () => {
    const e = new EyesToggle();
    let toggles = 0;
    for (let t = 0; t < 6000; t += 66) {
      const blink = t % 1000 < 200; // parpadeo de 200 ms cada segundo
      if (e.update(blink ? closed : NEUTRAL, th, t).toggle) toggles++;
      if (e.update({ ...NEUTRAL, blinkL: 0.9 }, th, t + 1).toggle) toggles++; // guiño sostenido
    }
    expect(toggles).toBe(0);
  });
});
