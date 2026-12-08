import { describe, expect, it } from "vitest";
import { rectFromCorners } from "../features";
import { GestureEngine } from "../gestureEngine";
import { KeySnap, magnetFromWindow } from "../keyMagnet";
import type { Action, KeyMagnet } from "../types";
import { synthHand } from "./synthHand";

/** teclado de una fila de 5 teclas en la mitad de abajo de la pantalla */
const KB: KeyMagnet = {
  area: { x: 0, y: 0.5, w: 1, h: 0.5 },
  keys: [0, 1, 2, 3, 4].map((i) => ({ x: i * 0.2 + 0.01, y: 0.55, w: 0.18, h: 0.4 })),
};
const centerOf = (i: number) => ({ x: i * 0.2 + 0.1, y: 0.75 });

describe("imán de teclas", () => {
  it("fuera del teclado no toca el cursor; dentro lo lleva al centro de la tecla", () => {
    const s = new KeySnap();
    expect(s.apply({ x: 0.33, y: 0.2 }, KB, 16 / 9)).toEqual({ x: 0.33, y: 0.2 });
    expect(s.apply({ x: 0.33, y: 0.6 }, KB, 16 / 9)).toEqual(centerOf(1));
    expect(s.key).toBe(1);
    // entre dos teclas (en la separación) va a la de centro más cercano
    expect(s.apply({ x: 0.405, y: 0.7 }, null, 16 / 9)).toEqual({ x: 0.405, y: 0.7 });
  });

  it("pasa las teclas de fracciones de la ventana al escritorio virtual", () => {
    const m = magnetFromWindow({ x: 0.1, y: 0.6, w: 0.8, h: 0.4 }, [{ x: 0.5, y: 0.5, w: 0.1, h: 0.25 }]);
    expect(m!.area).toEqual({ x: 0.1, y: 0.6, w: 0.8, h: 0.4 });
    expect(m!.keys[0].x).toBeCloseTo(0.5);
    expect(m!.keys[0].y).toBeCloseTo(0.8);
    expect(m!.keys[0].w).toBeCloseTo(0.08);
    expect(m!.keys[0].h).toBeCloseTo(0.1);
    expect(magnetFromWindow(null, [{ x: 0, y: 0, w: 1, h: 1 }])).toBeNull();
    expect(magnetFromWindow({ x: 0, y: 0, w: 1, h: 1 }, [])).toBeNull();
  });

  it("con histéresis: rozar la tecla vecina no la cambia, entrar bien sí", () => {
    const s = new KeySnap();
    s.apply({ x: 0.3, y: 0.75 }, KB, 16 / 9);
    expect(s.key).toBe(1);
    expect(s.apply({ x: 0.42, y: 0.75 }, KB, 16 / 9)).toEqual(centerOf(1)); // apenas dentro de la 2
    expect(s.apply({ x: 0.48, y: 0.75 }, KB, 16 / 9)).toEqual(centerOf(2));
    expect(s.apply({ x: 0.385, y: 0.75 }, KB, 16 / 9)).toEqual(centerOf(2)); // vuelve apenas: sigue en la 2
  });

  it("imán universal: con la mano lenta engancha al centro del botón; pasando rápido, no", () => {
    type Move = Extract<Action, { type: "move" }>;
    const sweep = (step: number, uiMagnet: KeyMagnet | null): Move[] => {
      const engine = new GestureEngine({ uiMagnet, clickMode: "pinch" }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
      const log: Action[] = [...engine.setEnabled(true)];
      let t = 1000;
      for (let i = 0; i < 8; i++) log.push(...engine.update(synthHand({ x: 0.45, y: 0.5, pinch: 1.2 }), (t += 70)).actions);
      for (let x = 0.45; x <= 0.55; x += step) {
        log.push(...engine.update(synthHand({ x, y: 0.5, pinch: 1.2 }), (t += 70)).actions);
      }
      return log.filter((a): a is Move => a.type === "move");
    };
    // un botón justo en medio del recorrido libre
    const free = sweep(0.002, null);
    const mid = free[Math.floor(free.length / 2)];
    const btn = { x: mid.x - 0.02, y: mid.y - 0.015, w: 0.04, h: 0.03 };
    const magnet: KeyMagnet = { area: { x: btn.x - 0.015, y: btn.y - 0.02, w: btn.w + 0.03, h: btn.h + 0.04 }, keys: [btn] };
    const isCenter = (m: Move) => Math.abs(m.x - mid.x) < 1e-9 && Math.abs(m.y - mid.y) < 1e-9;
    const inArea = (m: Move) =>
      m.x >= magnet.area.x && m.x <= magnet.area.x + magnet.area.w && m.y >= magnet.area.y && m.y <= magnet.area.y + magnet.area.h;

    // lenta: entra al área y queda en el centro (el motor no repite un movimiento al mismo punto)
    const slow = sweep(0.002, magnet).filter(inArea);
    expect(slow.length).toBeGreaterThan(0);
    for (const m of slow) expect(isCenter(m)).toBe(true);
    // rápida: cruza el área sin engancharse
    const fast = sweep(0.03, magnet).filter(inArea);
    expect(fast.length).toBeGreaterThan(0);
    expect(fast.some(isCenter)).toBe(false);
  });

  it("en el motor: con el teclado abierto los movimientos van a centros de tecla y el clic también", () => {
    const engine = new GestureEngine(
      { keyMagnet: KB, clickMode: "pinch" },
      rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }),
    );
    const log: Action[] = [...engine.setEnabled(true)];
    let t = 1000;
    const hand = (o: Parameters<typeof synthHand>[0]) => {
      t += 70;
      log.push(...engine.update(synthHand(o), t).actions);
    };
    // la mano baja hasta la zona del teclado y recorre de izquierda a derecha
    for (let i = 0; i < 12; i++) hand({ x: 0.5, y: 0.45 + i * 0.015, pinch: 1.2 });
    for (let i = 0; i < 20; i++) hand({ x: 0.62 - i * 0.012, y: 0.63, pinch: 1.2 });
    const centers = new Set(KB.keys.map((_, i) => `${centerOf(i).x.toFixed(4)},${centerOf(i).y.toFixed(4)}`));
    const inKb = log.filter((a): a is Extract<Action, { type: "move" }> => a.type === "move" && a.y >= 0.5);
    expect(inKb.length).toBeGreaterThan(2);
    for (const m of inKb) expect(centers.has(`${m.x.toFixed(4)},${m.y.toFixed(4)}`)).toBe(true);
    // pinza: el botón se aprieta en el centro de una tecla
    for (const p of [0.9, 0.6, 0.35, 0.15, 0.15, 0.15]) hand({ x: 0.38, y: 0.63, pinch: p });
    const down = log.find((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }> | undefined;
    expect(down).toBeDefined();
    expect(centers.has(`${down!.x.toFixed(4)},${down!.y.toFixed(4)}`)).toBe(true);
  });
});
