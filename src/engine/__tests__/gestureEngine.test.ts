import { describe, expect, it } from "vitest";
import { GestureEngine } from "../gestureEngine";
import { rectFromCorners } from "../features";
import { layoutFromPixels } from "../screens";
import { Action, EngineConfig, HandFrame } from "../types";
import { synthHand, SynthOptions } from "./synthHand";

const FRAME_MS = 33;

/** Arnés: avanza el reloj, alimenta frames y acumula las acciones emitidas. */
class Harness {
  t = 1000;
  readonly engine: GestureEngine;
  readonly log: Action[] = [];

  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine(cfg, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.log.push(...this.engine.setEnabled(true));
  }

  frame(f: HandFrame | null, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      out.push(...this.engine.update(f, this.t).actions);
    }
    this.log.push(...out);
    return out;
  }

  hand(o: SynthOptions, n = 1): Action[] {
    return this.frame(synthHand(o), n);
  }

  /** Transición gradual de pinza seguida de dos frames en el valor final. */
  pinchTo(from: number, to: number, steps: number, pos: { x: number; y: number }, extra: Partial<SynthOptions> = {}): Action[] {
    const out: Action[] = [];
    for (let i = 1; i <= steps; i++) {
      out.push(...this.hand({ ...pos, ...extra, pinch: from + ((to - from) * i) / steps }));
    }
    out.push(...this.hand({ ...pos, ...extra, pinch: to }, 2));
    return out;
  }

  cursor() {
    return this.engine.update(null, this.t).cursor!;
  }

  get state() {
    return this.engine.currentState;
  }
}

const count = (a: Action[], type: Action["type"]) => a.filter((x) => x.type === type).length;
const deltas = (a: Action[], type: "scroll" | "hscroll") =>
  a.filter((x) => x.type === type).map((x) => (x as { delta: number }).delta);
const CENTER = { x: 0.5, y: 0.5 };

describe("pinza y clic", () => {
  it("una pinza sostenida emite una sola pulsación", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 5, CENTER);
    const held = h.hand({ ...CENTER, pinch: 0.15 }, 90); // ~3 s sosteniendo
    expect(count(h.log, "leftDown")).toBe(1);
    expect(count(held, "leftDown")).toBe(0);
    expect(count(h.log, "leftUp")).toBe(0);
    expect(h.engine.isButtonDown).toBe(true);
  });

  it("soltar la pinza libera el botón una sola vez", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 5, CENTER);
    h.hand({ ...CENTER, pinch: 0.15 }, 5);
    h.pinchTo(0.15, 1.2, 5, CENTER);
    h.hand({ ...CENTER, pinch: 1.2 }, 30);
    expect(count(h.log, "leftDown")).toBe(1);
    expect(count(h.log, "leftUp")).toBe(1);
    expect(h.log.findIndex((a) => a.type === "leftDown")).toBeLessThan(h.log.findIndex((a) => a.type === "leftUp"));
  });

  it("una pinza breve es un clic: sin movimientos entre pulsar y soltar", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 15);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    h.pinchTo(0.15, 1.2, 4, CENTER);
    const iDown = h.log.findIndex((a) => a.type === "leftDown");
    const iUp = h.log.findIndex((a) => a.type === "leftUp");
    expect(iDown).toBeGreaterThanOrEqual(0);
    expect(iUp).toBeGreaterThan(iDown);
    expect(h.log.slice(iDown + 1, iUp).filter((a) => a.type === "move")).toHaveLength(0);
  });

  it("el clic cae en la posición previa a cerrar los dedos y el cursor no salta al soltar", () => {
    const h = new Harness({ tipWeight: 0.6 }); // exagera el efecto de la curvatura
    h.hand({ ...CENTER, pinch: 1.2 }, 40);
    const before = h.cursor();
    h.pinchTo(1.2, 0.15, 6, CENTER);
    const down = h.log.find((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>;
    expect(down).toBeDefined();
    expect(Math.abs(down.x - before.x)).toBeLessThan(0.002);
    expect(Math.abs(down.y - before.y)).toBeLessThan(0.002);
    h.pinchTo(0.15, 1.2, 6, CENTER);
    for (const a of h.hand({ ...CENTER, pinch: 1.2 }, 15)) {
      if (a.type === "move") {
        expect(Math.abs(a.x - down.x)).toBeLessThan(0.002);
        expect(Math.abs(a.y - down.y)).toBeLessThan(0.002);
      }
    }
  });

  it("la histéresis evita rebotes entre los dos umbrales", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    for (let i = 0; i < 40; i++) h.hand({ ...CENTER, pinch: i % 2 ? 0.36 : 0.44 });
    expect(count(h.log, "leftDown")).toBe(1);
    expect(count(h.log, "leftUp")).toBe(0);
  });

  it("un frame aislado de pinza (p. ej. perspectiva rara) no dispara un clic", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.hand({ ...CENTER, pinch: 0.15 }, 1);
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    expect(count(h.log, "leftDown")).toBe(0);
  });
});

describe("perspectiva", () => {
  for (const [name, rot] of [
    ["mano inclinada hacia la cámara", { pitch: 50 }],
    ["mano girada de costado", { yaw: 60 }],
    ["mano rotada en el plano", { roll: 35 }],
  ] as const) {
    it(`${name}: la pinza se reconoce igual y emite una sola pulsación`, () => {
      const h = new Harness();
      h.hand({ ...CENTER, ...rot, pinch: 1.2 }, 10);
      h.pinchTo(1.2, 0.15, 5, CENTER, rot);
      h.hand({ ...CENTER, ...rot, pinch: 0.15 }, 30);
      expect(count(h.log, "leftDown")).toBe(1);
      h.pinchTo(0.15, 1.2, 5, CENTER, rot);
      expect(count(h.log, "leftUp")).toBe(1);
    });
  }

  it("rotar la mano abierta no produce clics", () => {
    const h = new Harness();
    for (let i = 0; i <= 30; i++) h.hand({ ...CENTER, pinch: 1.0, yaw: i * 2, pitch: i, roll: -i });
    expect(count(h.log, "leftDown")).toBe(0);
    expect(count(h.log, "rightClick")).toBe(0);
  });
});

describe("arrastre", () => {
  it("mantener la pinza y mover la mano arrastra; soltar libera", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 15);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    for (let i = 1; i <= 20; i++) h.hand({ x: 0.5 - i * 0.006, y: 0.5, pinch: 0.15 });
    expect(h.state).toBe("dragging");
    h.pinchTo(0.15, 1.2, 4, { x: 0.38, y: 0.5 });
    const iDown = h.log.findIndex((a) => a.type === "leftDown");
    const iUp = h.log.findIndex((a) => a.type === "leftUp");
    const moves = h.log.slice(iDown + 1, iUp).filter((a) => a.type === "move") as Extract<Action, { type: "move" }>[];
    expect(moves.length).toBeGreaterThan(5);
    const down = h.log[iDown] as Extract<Action, { type: "leftDown" }>;
    expect(moves[moves.length - 1].x).toBeGreaterThan(down.x + 0.1);
    expect(count(h.log, "leftDown")).toBe(1);
    expect(count(h.log, "leftUp")).toBe(1);
  });

  it("un temblor pequeño con la pinza cerrada no inicia arrastre", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 15);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    for (let i = 0; i < 30; i++) h.hand({ x: 0.5 + (i % 2 ? 0.001 : -0.001), y: 0.5, pinch: 0.15 });
    expect(h.state).toBe("pinching");
  });
});

describe("pérdida de seguimiento y recuperación", () => {
  it("perder la mano en mitad de un arrastre emite la liberación", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    for (let i = 1; i <= 10; i++) h.hand({ x: 0.5 - i * 0.008, y: 0.5, pinch: 0.15 });
    expect(h.state).toBe("dragging");
    const lost = h.frame(null, 12);
    expect(count(lost, "leftUp")).toBe(1);
    expect(h.engine.isButtonDown).toBe(false);
    expect(h.state).toBe("searching");
  });

  it("un parpadeo breve del seguimiento no suelta el arrastre", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    h.frame(null, 2);
    h.hand({ ...CENTER, pinch: 0.15 }, 3);
    expect(count(h.log, "leftUp")).toBe(0);
    expect(h.engine.isButtonDown).toBe(true);
  });

  it("al recuperar la mano exige una posición neutra antes de otra pinza", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.frame(null, 12);
    h.hand({ ...CENTER, pinch: 0.15 }, 20);
    expect(count(h.log, "leftDown")).toBe(0);
    h.pinchTo(0.15, 1.2, 4, CENTER);
    h.hand({ ...CENTER, pinch: 1.2 }, 5);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    expect(count(h.log, "leftDown")).toBe(1);
  });

  it("pausar con el botón presionado lo libera y deja de emitir", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    expect(h.engine.isButtonDown).toBe(true);
    expect(h.engine.setEnabled(false)).toEqual([{ type: "leftUp" }]);
    expect(h.hand({ x: 0.4, y: 0.4, pinch: 0.15 }, 10)).toHaveLength(0);
    expect(h.state).toBe("paused");
  });

  it("forceRelease (cámara desconectada) libera el botón una sola vez", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    expect(h.engine.forceRelease()).toEqual([{ type: "leftUp" }]);
    expect(h.engine.forceRelease()).toEqual([]);
  });
});

describe("puntero", () => {
  it("mover la mano a la derecha mueve el cursor a la derecha (vista espejada)", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    const start = h.cursor();
    for (let i = 1; i <= 20; i++) h.hand({ x: 0.5 - i * 0.005, y: 0.5 });
    h.hand({ x: 0.4, y: 0.5 }, 20);
    expect(h.cursor().x).toBeGreaterThan(start.x + 0.15);
  });

  it("el cursor queda limitado a los bordes", () => {
    const h = new Harness();
    h.hand({ x: 0.02, y: 0.98 }, 40);
    const c = h.cursor();
    expect(c.x).toBeGreaterThan(0.999);
    expect(c.y).toBeGreaterThan(0.999);
  });

  it("una mano quieta no genera movimientos tras estabilizarse", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 60);
    expect(count(h.hand({ ...CENTER }, 30), "move")).toBe(0);
  });
});

describe("varios monitores", () => {
  // Principal 1920×1080 a la izquierda, secundario 2560×1440 a la derecha (más alto).
  const layout = layoutFromPixels([
    { x: 0, y: 0, w: 1920, h: 1080, primary: true },
    { x: 1920, y: -200, w: 2560, h: 1440, primary: false },
  ]);

  it("en modo 'todas' la mano recorre ambos monitores", () => {
    const h = new Harness({ layout, monitorMode: "all" });
    h.hand({ x: 0.68, y: 0.5 }, 40); // izquierda del usuario
    expect(h.cursor().x).toBeLessThan(layout.monitors[1].x);
    h.hand({ x: 0.32, y: 0.5 }, 40); // derecha del usuario
    expect(h.cursor().x).toBeGreaterThan(layout.monitors[1].x);
  });

  it("nunca deja el cursor en una zona sin pantalla", () => {
    const h = new Harness({ layout, monitorMode: "all" });
    h.hand({ x: 0.68, y: 0.69 }, 40); // abajo a la izquierda: debajo del principal no hay pantalla
    const c = h.cursor();
    const inside = layout.monitors.some((m) => c.x >= m.x && c.x <= m.x + m.w && c.y >= m.y && c.y <= m.y + m.h);
    expect(inside).toBe(true);
  });

  it("en modo 'principal' el cursor no sale del monitor principal", () => {
    const h = new Harness({ layout, monitorMode: "primary" });
    h.hand({ x: 0.31, y: 0.31 }, 40);
    const p = layout.monitors[layout.primary];
    const c = h.cursor();
    expect(c.x).toBeLessThanOrEqual(p.x + p.w);
    expect(c.y).toBeGreaterThanOrEqual(p.y);
    expect(c.y).toBeLessThanOrEqual(p.y + p.h);
  });
});

describe("scroll con el puño", () => {
  const grab = (h: Harness, pos = CENTER) => {
    h.hand({ ...pos }, 15);
    h.hand({ ...pos, pose: "fist" }, 6);
    expect(h.state).toBe("scrolling");
  };

  it("cerrar el puño y subir la mano baja la página (el contenido sigue a la mano)", () => {
    const h = new Harness();
    grab(h);
    const out: Action[] = [];
    for (let i = 1; i <= 10; i++) out.push(...h.hand({ x: 0.5, y: 0.5 - i * 0.01, pose: "fist" }));
    const d = deltas(out, "scroll");
    expect(d.length).toBeGreaterThan(3);
    expect(d.every((v) => v < 0)).toBe(true);
    // recorrido proporcional: ~0.1 de imagen ≈ 0.7 palmas → ~5,5 muescas
    const total = -d.reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(300);
    expect(total).toBeLessThan(1200);
    expect(count(out, "leftDown")).toBe(0);
  });

  it("quedarse quieto con el puño cerrado no hace scroll", () => {
    const h = new Harness();
    grab(h);
    h.hand({ x: 0.5, y: 0.45, pose: "fist" }, 10);
    expect(deltas(h.hand({ x: 0.5, y: 0.45, pose: "fist" }, 20), "scroll")).toHaveLength(0);
  });

  it("la dirección se puede invertir", () => {
    const h = new Harness({ scrollInvert: true });
    grab(h);
    const out: Action[] = [];
    for (let i = 1; i <= 10; i++) out.push(...h.hand({ x: 0.5, y: 0.5 - i * 0.01, pose: "fist" }));
    expect(deltas(out, "scroll").every((v) => v > 0)).toBe(true);
  });

  it("arrastrar el puño hacia los costados hace scroll horizontal", () => {
    const h = new Harness();
    grab(h);
    const out: Action[] = [];
    // derecha del usuario = izquierda de la imagen sin espejar
    for (let i = 1; i <= 10; i++) out.push(...h.hand({ x: 0.5 - i * 0.01, y: 0.5, pose: "fist" }));
    const d = deltas(out, "hscroll");
    expect(d.length).toBeGreaterThan(3);
    expect(d.every((v) => v < 0)).toBe(true);
    expect(deltas(out, "scroll")).toHaveLength(0);
  });

  it("formar el puño no produce un clic aunque pulgar e índice se rocen", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 15);
    for (const c of [0.2, 0.4, 0.6, 0.6, 0.8, 1, 1, 1, 1]) {
      h.hand({ ...CENTER, curls: { index: c, middle: Math.min(1, 0.85 + c), ring: 1, pinky: 1 } });
    }
    expect(count(h.log, "leftDown")).toBe(0);
    expect(h.state).toBe("scrolling");
  });

  it("al abrir la mano no hay clics ni saltos del cursor", () => {
    const h = new Harness({ scrollInertia: false });
    h.hand({ ...CENTER }, 20);
    const before = h.cursor();
    grab(h);
    for (let i = 1; i <= 8; i++) h.hand({ x: 0.5, y: 0.5 - i * 0.01, pose: "fist" });
    const exit = h.hand({ x: 0.5, y: 0.42, pinch: 0.2 }, 15);
    expect(count(exit, "leftDown")).toBe(0);
    for (const a of exit) {
      if (a.type === "move") {
        expect(Math.abs(a.x - before.x)).toBeLessThan(0.003);
        expect(Math.abs(a.y - before.y)).toBeLessThan(0.003);
      }
    }
    expect(h.state).toBe("pointing");
  });

  it("soltar el puño en movimiento deja una inercia que se apaga sola", () => {
    const h = new Harness({ scrollInertia: true });
    grab(h);
    for (let i = 1; i <= 8; i++) h.hand({ x: 0.5, y: 0.5 - i * 0.02, pose: "fist" });
    const after = h.hand({ x: 0.5, y: 0.34, pose: "open" }, 40);
    const d = deltas(after, "scroll");
    expect(d.length).toBeGreaterThan(2);
    expect(d.every((v) => v < 0)).toBe(true);
    expect(deltas(h.hand({ x: 0.5, y: 0.34, pose: "open" }, 10), "scroll")).toHaveLength(0);
  });

  it("no entra en scroll con la pinza presionada", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 10);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    h.hand({ ...CENTER, pinch: 0.15, curls: { middle: 1, ring: 1, pinky: 1 } }, 10);
    expect(h.state).not.toBe("scrolling");
  });
});

describe("dedos medio y anular", () => {
  // Pulgar contra la punta del medio (preparación del chasquido); el anular y el meñique cerrados.
  const PRE = { ...CENTER, middlePinch: 0.12, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } };
  // Después del chasquido: el medio golpeó la palma y el pulgar quedó junto al índice.
  const POST = { ...CENTER, pinch: 0.6, curls: { middle: 1, ring: 1, pinky: 1 } };

  it("un chasquido emite un clic izquierdo completo en la posición previa", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    const before = h.cursor();
    h.hand(PRE, 6);
    h.hand(POST, 6);
    const downs = h.log.filter((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>[];
    expect(downs).toHaveLength(1);
    expect(count(h.log, "leftUp")).toBe(1);
    expect(count(h.log, "middleClick")).toBe(0);
    expect(Math.abs(downs[0].x - before.x)).toBeLessThan(0.003);
    // el pulgar apoyado junto al índice después del chasquido no es una pinza
    h.hand({ ...POST, pinch: 0.15 }, 10);
    expect(count(h.log, "leftDown")).toBe(1);
    expect(h.engine.lastSnapAt).toBeGreaterThan(0);
  });

  it("el chasquido también se reconoce si la cámara pierde la mano un instante", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    h.hand(PRE, 5);
    h.frame(null, 2); // desenfoque del movimiento
    h.hand(POST, 5);
    expect(count(h.log, "leftDown")).toBe(1);
  });

  // Con manos reales: chasquido rápido en que el pulgar apenas roza la punta del medio (un cuadro,
  // sin llegar a tocarla) y el medio golpea la palma enseguida; el pulgar cae junto al índice.
  const GRAZE = { ...CENTER, middlePinch: 0.45, curls: { middle: 0.3, ring: 0.9, pinky: 0.9 } };
  const SLAM = { ...POST, trigger: 0.4 };

  it("chasquido suelto: un roce del pulgar y el golpe del medio en el cuadro siguiente", () => {
    const h = new Harness({ clickMode: "snap" });
    h.hand({ ...CENTER }, 20);
    const before = h.cursor();
    h.hand(GRAZE, 1);
    h.hand(SLAM, 6);
    const downs = h.log.filter((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>[];
    expect(downs).toHaveLength(1);
    expect(h.engine.lastSnapAt).toBeGreaterThan(0);
    expect(Math.abs(downs[0].x - before.x)).toBeLessThan(0.003);
  });

  it("chasquido suelto: el medio que se cierra de a poco (formar la pistola, apuntar) no es chasquido", () => {
    const h = new Harness({ clickMode: "snap" });
    h.hand({ ...CENTER }, 20);
    h.hand(GRAZE, 1);
    for (const middle of [0.45, 0.6, 0.75, 0.9, 1]) h.hand({ ...SLAM, curls: { middle, ring: 0.9, pinky: 0.9 } }, 1);
    h.hand(SLAM, 5);
    expect(count(h.log, "leftDown")).toBe(0);
    expect(h.engine.lastSnapAt).toBe(-Infinity);
  });

  it("chasquido suelto: si el pulgar no cae junto al índice (una «L») no es chasquido", () => {
    const h = new Harness({ clickMode: "snap" });
    h.hand({ ...CENTER }, 20);
    h.hand(GRAZE, 1);
    h.hand({ ...POST, pose: "L", trigger: 1.3 }, 6);
    expect(h.engine.lastSnapAt).toBe(-Infinity);
  });

  it("con el anular junto al pulgar, un roce sin chasquido no gasta el siguiente (ni da clic derecho)", () => {
    // el pulgar entre el medio y el anular, como en tus muestras: toca, se separa apenas del
    // medio (el anular sigue cerca) y recién después chasquea
    const NEAR = { ...CENTER, middlePinch: 0.12, ringPinch: 0.3, curls: { middle: 0.3, ring: 0.7, pinky: 0.7 } };
    const AWAY = { ...NEAR, middlePinch: 0.9 };
    const h = new Harness({ clickMode: "both", rightClick: true, middleClick: false });
    h.hand({ ...CENTER }, 20);
    h.hand(NEAR, 3);
    h.hand(AWAY, 4);
    h.hand(NEAR, 4);
    h.hand(SLAM, 6);
    expect(count(h.log, "leftDown")).toBe(1);
    expect(h.engine.lastSnapAt).toBeGreaterThan(0);
    expect(count(h.log, "rightClick")).toBe(0);
  });

  it("dos chasquidos seguidos dan doble clic (dentro de los 500 ms de Windows)", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    const downs: number[] = [];
    const seq: [SynthOptions, number][] = [[PRE, 4], [POST, 3], [PRE, 4], [POST, 4]];
    for (const [pose, n] of seq) {
      for (let i = 0; i < n; i++) {
        for (const a of h.hand(pose)) if (a.type === "leftDown") downs.push(h.t);
      }
    }
    expect(downs).toHaveLength(2);
    expect(downs[1] - downs[0]).toBeLessThan(500);
    expect(count(h.log, "leftUp")).toBe(2);
    const pos = h.log.filter((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>[];
    expect(Math.abs(pos[0].x - pos[1].x)).toBeLessThan(0.002); // mismo lugar: Windows lo toma como doble
  });

  it("con el pulgar apoyado en el medio el cursor se sigue moviendo y al levantarlo no hay clic", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    const rest = { middlePinch: 0.12, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } };
    const moves: Action[] = [];
    for (let i = 0; i < 45; i++) moves.push(...h.hand({ x: 0.5 - i * 0.003, y: 0.5, ...rest })); // ~1,5 s
    // los primeros ~400 ms quieto; después vuelve a seguir la mano
    expect(moves.filter((a) => a.type === "move").length).toBeGreaterThan(20);
    h.hand({ x: 0.365, y: 0.5, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } }, 10);
    expect(count(h.log, "middleClick")).toBe(0);
    expect(count(h.log, "leftDown")).toBe(0);
  });

  it("un chasquido después de tener el pulgar apoyado hace clic donde está el cursor", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    for (let i = 0; i < 30; i++) h.hand({ ...PRE, x: 0.5 - i * 0.004 });
    h.hand({ ...PRE, x: 0.384 }, 10); // quieto un momento
    const before = h.cursor();
    h.hand({ ...POST, x: 0.384 }, 5);
    const down = h.log.find((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>;
    expect(down).toBeDefined();
    expect(Math.abs(down.x - before.x)).toBeLessThan(0.01);
  });

  it("tocar pulgar y medio y separarlos sin chasquear es un clic central", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    h.hand(PRE, 6);
    h.hand({ ...CENTER, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } }, 10);
    expect(count(h.log, "middleClick")).toBe(1);
    expect(count(h.log, "leftDown")).toBe(0);
  });

  it("en modo solo pinza el chasquido no hace clic (pero el toque sí da clic central)", () => {
    const h = new Harness({ clickMode: "pinch" });
    h.hand({ ...CENTER }, 20);
    h.hand(PRE, 6);
    h.hand(POST, 10);
    expect(count(h.log, "leftDown")).toBe(0);
  });

  it("cerrar el puño desde la preparación del chasquido no hace clic", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    h.hand(PRE, 6);
    h.hand({ ...CENTER, pose: "fist" }, 8);
    expect(count(h.log, "leftDown")).toBe(0);
    expect(h.state).toBe("scrolling");
  });

  it("pulgar + anular es un solo clic derecho", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 15);
    for (const r of [1.0, 0.6, 0.3, 0.12]) h.hand({ ...CENTER, ringPinch: r });
    h.hand({ ...CENTER, ringPinch: 0.12 }, 30);
    expect(count(h.log, "rightClick")).toBe(1);
    expect(count(h.log, "leftDown")).toBe(0);
    expect(count(h.log, "middleClick")).toBe(0);
    h.hand({ ...CENTER, ringPinch: 1.0 }, 5);
    h.hand({ ...CENTER, ringPinch: 0.12 }, 6);
    expect(count(h.log, "rightClick")).toBe(2);
  });

  it("clic derecho y central se pueden desactivar", () => {
    const h = new Harness({ rightClick: false, middleClick: false });
    h.hand({ ...CENTER }, 15);
    h.hand({ ...CENTER, ringPinch: 0.12 }, 20);
    h.hand({ ...CENTER }, 10);
    h.hand(PRE, 6);
    h.hand({ ...CENTER, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } }, 10);
    expect(count(h.log, "rightClick")).toBe(0);
    expect(count(h.log, "middleClick")).toBe(0);
  });
});

describe("gestos de dos manos en curso", () => {
  it("con el puntero suspendido no hay movimientos ni clics", () => {
    const h = new Harness();
    h.hand({ ...CENTER }, 20);
    h.engine.suspend(h.t + 600);
    const out: Action[] = [];
    for (let i = 1; i <= 10; i++) out.push(...h.hand({ x: 0.5 - i * 0.01, y: 0.5 }));
    out.push(...h.pinchTo(1.2, 0.15, 4, { x: 0.4, y: 0.5 }));
    expect(out.filter((a) => a.type === "move" || a.type === "leftDown")).toHaveLength(0);
    // al terminar la suspensión vuelve a seguir la mano
    const after = h.hand({ x: 0.35, y: 0.5 }, 30);
    expect(count(after, "move")).toBeGreaterThan(0);
  });
});

describe("modo chasquido: la pinza solo arrastra", () => {
  it("una pinza breve no hace clic", () => {
    const h = new Harness({ clickMode: "snap" });
    h.hand({ ...CENTER, pinch: 1.2 }, 15);
    h.pinchTo(1.2, 0.15, 4, CENTER);
    h.pinchTo(0.15, 1.2, 4, CENTER);
    expect(count(h.log, "leftDown")).toBe(0);
    expect(count(h.log, "leftUp")).toBe(0);
  });

  it("pinza + movimiento pulsa en el punto inicial y arrastra; abrir suelta", () => {
    const h = new Harness({ clickMode: "snap" });
    h.hand({ ...CENTER, pinch: 1.2 }, 20);
    const before = h.cursor();
    h.pinchTo(1.2, 0.15, 4, CENTER);
    for (let i = 1; i <= 15; i++) h.hand({ x: 0.5 - i * 0.006, y: 0.5, pinch: 0.15 });
    h.pinchTo(0.15, 1.2, 4, { x: 0.41, y: 0.5 });
    const down = h.log.find((a) => a.type === "leftDown") as Extract<Action, { type: "leftDown" }>;
    expect(down).toBeDefined();
    expect(Math.abs(down.x - before.x)).toBeLessThan(0.003);
    expect(count(h.log, "leftUp")).toBe(1);
  });
});

describe("orden de acciones", () => {
  it("cada pulsación tiene exactamente una liberación posterior en una sesión mixta", () => {
    const h = new Harness();
    for (let round = 0; round < 5; round++) {
      h.hand({ ...CENTER, pinch: 1.2 }, 8);
      h.pinchTo(1.2, 0.15, 4, CENTER);
      for (let i = 1; i <= 6; i++) h.hand({ x: 0.5 - i * 0.01, y: 0.5, pinch: 0.15 });
      if (round % 2) h.frame(null, 12);
      else h.pinchTo(0.15, 1.2, 4, { x: 0.44, y: 0.5 });
    }
    let down = false;
    for (const a of h.log) {
      if (a.type === "leftDown") {
        expect(down).toBe(false);
        down = true;
      } else if (a.type === "leftUp") {
        expect(down).toBe(true);
        down = false;
      }
    }
    expect(down).toBe(false);
    expect(count(h.log, "leftDown")).toBe(5);
  });
});

describe("cursor visible: qué tan cerca está el clic", () => {
  const approach = (h: Harness, o: SynthOptions) => {
    h.hand(o);
    return h.engine.update(synthHand(o), (h.t += FRAME_MS)).approach;
  };

  it("crece a medida que los dedos se acercan y llega a 1 con el botón apretado", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    const far = approach(h, { ...CENTER, pinch: 1.2 });
    h.hand({ ...CENTER, pinch: 0.6 }, 3);
    const mid = approach(h, { ...CENTER, pinch: 0.6 });
    h.hand({ ...CENTER, pinch: 0.4 }, 3);
    const near = approach(h, { ...CENTER, pinch: 0.4 });
    expect(far).toBe(0);
    expect(mid).toBeGreaterThan(0);
    expect(near).toBeGreaterThan(mid);
    expect(near).toBeLessThan(1);
    h.pinchTo(0.4, 0.15, 3, CENTER);
    expect(h.engine.isButtonDown).toBe(true);
    expect(approach(h, { ...CENTER, pinch: 0.15 })).toBe(1);
  });

  it("sin mano o en pausa es 0", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 10);
    h.hand({ ...CENTER, pinch: 0.5 }, 3);
    expect(h.engine.update(null, (h.t += FRAME_MS)).approach).toBe(0);
    h.engine.setEnabled(false);
    expect(h.engine.update(synthHand({ ...CENTER, pinch: 0.5 }), (h.t += FRAME_MS)).approach).toBe(0);
  });
});

describe("pulgar apoyado al apuntar", () => {
  it("apoyar y levantar el pulgar sobre el medio doblado no hace clic central ni chasquido", () => {
    const h = new Harness({ clickMode: "both", middleClick: true, rightClick: true });
    h.hand({ ...CENTER, pinch: 1.2 }, 12);
    for (let rep = 0; rep < 4; rep++) {
      // pose de apuntar (medio, anular y meñique doblados) con el pulgar sobre el medio
      h.hand({ ...CENTER, middlePinch: 0.15 }, 6);
      h.hand({ ...CENTER }, 6);
    }
    expect(h.log.some((a) => a.type === "middleClick" || a.type === "leftDown" || a.type === "rightClick")).toBe(false);
  });

  it("el mismo toque con el medio casi estirado sí es un clic central", () => {
    const h = new Harness({ clickMode: "both", middleClick: true });
    h.hand({ ...CENTER, pinch: 1.2 }, 12);
    h.hand({ ...CENTER, middlePinch: 0.15, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } }, 4);
    h.hand({ ...CENTER, curls: { middle: 0.2, ring: 0.9, pinky: 0.9 } }, 8);
    expect(h.log.filter((a) => a.type === "middleClick")).toHaveLength(1);
  });
});
