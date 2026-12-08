import { describe, expect, it } from "vitest";
import { computeFeatures, rectFromCorners } from "../features";
import { GestureEngine } from "../gestureEngine";
import type { Action, EngineConfig } from "../types";
import { ARM_MS, IDLE_MS, REGRIP_MS } from "../volumeKnob";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME_MS = 70; // 14 fps

class Harness {
  t = 1000;
  readonly engine: GestureEngine;
  readonly log: Action[] = [];
  state = "";
  dwell = 0;

  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine({ volumeKnob: true, ...cfg }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.log.push(...this.engine.setEnabled(true));
  }

  hand(o: SynthOptions | null, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      const r = this.engine.update(o ? synthHand(o) : null, this.t);
      out.push(...r.actions);
      this.state = r.state;
      this.dwell = r.dwell;
    }
    this.log.push(...out);
    return out;
  }
}

const CENTER = { x: 0.5, y: 0.5 };
const CLAW = { ...CENTER, pose: "claw" as const };
/** roll negativo de la mano sintética = giro horario visto por el usuario */
const turn = (deg: number) => ({ ...CLAW, roll: -deg });
const volume = (a: Action[]) => a.reduce((s, x) => s + (x.type === "volume" ? x.steps : 0), 0);
const ARM_FRAMES = Math.ceil(ARM_MS / FRAME_MS) + 2;

/** desbloquea y gira de a poco hasta `deg` */
function grabAndTurn(h: Harness, deg: number, frames = 10): Action[] {
  h.hand(CLAW, ARM_FRAMES);
  const out: Action[] = [];
  for (let i = 1; i <= frames; i++) out.push(...h.hand(turn((deg * i) / frames)));
  // la mediana de 3 cuadros va un cuadro atrás: dos cuadros quietos al final
  out.push(...h.hand(turn(deg), 2));
  return out;
}

describe("pose «garra»", () => {
  it("se reconoce aunque la mano esté girada o inclinada, y no se confunde con las otras", () => {
    const is = (o: SynthOptions) => computeFeatures(synthHand(o), 0.2)!.clawPose;
    expect(is(CLAW)).toBe(true);
    expect(is(turn(45))).toBe(true);
    expect(is({ ...CLAW, yaw: 25 })).toBe(true);
    for (const pose of ["point", "open", "fist", "L", "call"] as const) expect(is({ ...CENTER, pose })).toBe(false);
    expect(is({ ...CENTER, pinch: 0.15 })).toBe(false);
  });
});

describe("perilla de volumen", () => {
  it("apagada por defecto: la garra y el giro no hacen nada", () => {
    const h = new Harness({ volumeKnob: false });
    h.hand(CENTER, 4);
    expect(volume(grabAndTurn(h, 40))).toBe(0);
    expect(h.state).toBe("pointing");
  });

  it("hace falta sostener la garra quieta: girar antes de desbloquear no cambia el volumen", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    h.hand(CLAW, 3); // menos de medio segundo
    for (let i = 1; i <= 6; i++) h.hand(turn(i * 8));
    expect(volume(h.log)).toBe(0);
    expect(h.state).toBe("pointing");
  });

  it("el anillo del cursor muestra el desbloqueo y después el cursor queda quieto", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    h.hand(CLAW, 3);
    expect(h.dwell).toBeGreaterThan(0.2);
    expect(h.dwell).toBeLessThan(1);
    h.hand(CLAW, ARM_FRAMES);
    expect(h.state).toBe("knob");
    const moves = grabAndTurn(h, 30).filter((a) => a.type === "move");
    expect(moves).toEqual([]);
  });

  it("horario sube y antihorario baja, un paso cada 10°", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    expect(volume(grabAndTurn(h, 40))).toBe(4);
    let back = 0;
    for (let i = 1; i <= 10; i++) back += volume(h.hand(turn(40 - i * 8))); // hasta −40°
    expect(back).toBeLessThanOrEqual(-7);
    expect(back).toBeGreaterThanOrEqual(-8);
  });

  it("un temblor de la mano no cambia el volumen", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    h.hand(CLAW, ARM_FRAMES);
    for (let i = 0; i < 30; i++) h.hand(turn(i % 2 ? 5 : -5));
    expect(volume(h.log)).toBe(0);
  });

  it("abrir la mano suelta; volver a agarrar enseguida sigue sin esperar (trinquete)", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    expect(volume(grabAndTurn(h, 50))).toBe(5);
    h.hand({ ...CENTER, pose: "open" }, 3);
    expect(h.state).toBe("pointing");
    // vuelve a agarrar con la mano derecha otra vez: el cero es el nuevo agarre
    h.hand(CLAW, 2);
    expect(h.state).toBe("knob");
    let more = 0;
    for (let i = 1; i <= 10; i++) more += volume(h.hand(turn(i * 5)));
    more += volume(h.hand(turn(50), 2));
    expect(more).toBe(5);
  });

  it("pasado el tiempo del trinquete, hay que volver a desbloquear", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    grabAndTurn(h, 20);
    h.hand({ ...CENTER, pose: "open" }, Math.ceil(REGRIP_MS / FRAME_MS) + 3);
    h.hand(CLAW, 2);
    expect(h.state).toBe("pointing");
    h.hand(CLAW, ARM_FRAMES);
    expect(h.state).toBe("knob");
  });

  it("girada más de 60° sigue sola, y deja de repetir al volver", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    const turned = volume(grabAndTurn(h, 70));
    expect(turned).toBeGreaterThanOrEqual(7); // 7 por el giro, quizá una repetición al llegar
    expect(turned).toBeLessThanOrEqual(8);
    const held = volume(h.hand(turn(70), 15)); // ~1 s → unos 5 pasos más
    expect(held).toBeGreaterThanOrEqual(4);
    expect(held).toBeLessThanOrEqual(6);
    h.hand(turn(50), 3);
    const before = volume(h.log);
    h.hand(turn(50), 10);
    expect(volume(h.log)).toBe(before);
  });

  it("agarrada sin girar se suelta sola y no vuelve a desbloquear hasta soltar la garra", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    h.hand(CLAW, ARM_FRAMES);
    h.hand(CLAW, Math.ceil(IDLE_MS / FRAME_MS) + 3);
    expect(h.state).toBe("pointing");
    h.hand(CLAW, ARM_FRAMES);
    expect(h.state).toBe("pointing");
    h.hand(CENTER, 3);
    h.hand(CLAW, ARM_FRAMES);
    expect(h.state).toBe("knob");
  });

  it("perder la mano o pausar suelta la perilla", () => {
    const h = new Harness();
    h.hand(CENTER, 4);
    h.hand(CLAW, ARM_FRAMES);
    h.hand(null, 8);
    expect(h.state).toBe("searching");
    h.hand(CLAW, 2);
    expect(h.state).toBe("pointing"); // sin trinquete después de perder la mano

    const p = new Harness();
    p.hand(CENTER, 4);
    p.hand(CLAW, ARM_FRAMES);
    p.engine.setEnabled(false);
    p.engine.setEnabled(true);
    p.hand(CLAW, 2);
    expect(p.state).toBe("pointing");
  });

  it("no hace clics al agarrar ni soltar, y el puño al soltar no hace scroll", () => {
    const h = new Harness();
    h.hand({ ...CENTER, pinch: 1.2 }, 6);
    grabAndTurn(h, 30);
    h.hand({ ...CENTER, pose: "fist" }, 12);
    expect(h.log.some((a) => a.type === "leftDown" || a.type === "scroll" || a.type === "hscroll")).toBe(false);
  });
});
