import { describe, expect, it } from "vitest";
import { computeFeatures, type HandFeatures } from "../features";
import { IDLE_CANCEL_MS, LOST_MS, WindowSwitcher } from "../switcher";
import type { Action } from "../types";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME_MS = 70; // 14 fps, la PC objetivo

const feat = (o: SynthOptions): HandFeatures => computeFeatures(synthHand(o), 0.2)!;

/** mano izquierda (en la imagen espejada, a la izquierda) que hace los gestos del selector */
const L = { x: 0.7, y: 0.5, hand: "Left" as const };
/** mano derecha que apunta */
const R = { x: 0.3, y: 0.5 };
const CALL = { ...L, pose: "call" as const };
/** pulgar «detonando»: abajo, contra el costado de los dedos, con el meñique estirado */
const PRESS = { ...CALL, trigger: 0.15 };

class Harness {
  t = 1000;
  readonly sw = new WindowSwitcher();
  readonly log: Action[] = [];
  holder = -1;
  canOpen = true;
  allowed: (i: number) => boolean = () => true;

  hands(list: SynthOptions[], n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      const r = this.sw.update(list.map(feat), this.t, this.allowed, this.canOpen);
      out.push(...r.actions);
      this.holder = r.holder;
    }
    this.log.push(...out);
    return out;
  }
}

const kinds = (a: Action[]) =>
  a.map((x) => (x.type === "switcherStep" ? `step:${x.dir}` : x.type === "switcherClose" ? `close:${x.accept}` : x.type));

describe("pose «llamame» 🤙 y toque del pulgar", () => {
  it("se reconoce, también con la mano algo girada, y no se confunde con las otras", () => {
    const is = (o: SynthOptions) => feat(o).callPose;
    expect(is(CALL)).toBe(true);
    expect(is({ ...CALL, yaw: 20 })).toBe(true);
    expect(is({ ...CALL, roll: -15 })).toBe(true);
    for (const pose of ["point", "open", "fist", "L", "claw"] as const) expect(is({ ...L, pose })).toBe(false);
  });

  it("con el pulgar abajo sigue siendo la pose del meñique (el selector no se suelta)", () => {
    const f = feat(PRESS);
    expect(f.callPose).toBe(false);
    expect(f.pinkyPose).toBe(true);
    expect(f.fist).toBe(false);
  });
});

describe("cambiar de ventana", () => {
  it("sostener abre el selector una vez y abrir la mano elige", () => {
    const h = new Harness();
    expect(kinds(h.hands([CALL], 6))).toEqual(["switcherOpen"]);
    expect(h.sw.active).toBe(true);
    expect(h.holder).toBe(0);
    expect(kinds(h.hands([{ ...L, pose: "open" }], 3))).toEqual(["close:true"]);
    expect(h.sw.active).toBe(false);
  });

  it("mostrar y soltar enseguida es un Alt + Tab común", () => {
    const h = new Harness();
    h.hands([CALL], 2);
    h.hands([L], 3);
    expect(kinds(h.log)).toEqual(["switcherOpen", "close:true"]);
  });

  it("cada toque del pulgar pasa a la ventana siguiente; sostenerlo abajo no repite", () => {
    const h = new Harness();
    h.hands([CALL], 3);
    for (let k = 0; k < 3; k++) {
      h.hands([PRESS], 3); // abajo varios cuadros: un solo paso
      h.hands([CALL], 2);
    }
    expect(kinds(h.log)).toEqual(["switcherOpen", "step:next", "step:next", "step:next"]);
    h.hands([{ ...L, pose: "open" }], 3);
    expect(kinds(h.log).at(-1)).toBe("close:true");
  });

  it("un pulgar a medio bajar (dentro de la histéresis) no suma pasos", () => {
    const h = new Harness();
    h.hands([CALL], 3);
    h.hands([PRESS], 2);
    for (let i = 0; i < 10; i++) h.hands([{ ...CALL, trigger: i % 2 ? 0.4 : 0.55 }]);
    expect(kinds(h.log).filter((k) => k.startsWith("step"))).toEqual(["step:next"]);
  });

  it("mover la mano de costado ya no recorre ventanas", () => {
    const h = new Harness();
    h.hands([CALL], 3);
    for (let i = 1; i <= 10; i++) h.hands([{ ...CALL, x: 0.7 - i * 0.02 }]);
    expect(kinds(h.log)).toEqual(["switcherOpen"]);
  });

  it("cerrar el puño cancela", () => {
    const h = new Harness();
    h.hands([CALL], 3);
    expect(kinds(h.hands([{ ...L, pose: "fist" }], 4))).toEqual(["close:false"]);
  });

  it("con el selector abierto por una mano, la otra queda libre para apuntar", () => {
    const h = new Harness();
    h.hands([R, CALL], 3);
    expect(h.sw.active).toBe(true);
    expect(h.holder).toBe(1);
    // la otra mano se mueve y hasta cambia de orden en la lista de MediaPipe: se sigue a la de 🤙
    for (let i = 0; i < 6; i++) h.hands([CALL, { ...R, x: 0.3 + i * 0.01, pinch: i % 2 ? 0.15 : 1.2 }]);
    expect(h.holder).toBe(0);
    h.hands([R, PRESS], 2);
    expect(h.holder).toBe(1);
    expect(kinds(h.log)).toEqual(["switcherOpen", "step:next"]);
  });

  it("commit() elige y suelta Alt; con la pose todavía puesta no se reabre", () => {
    const h = new Harness();
    h.hands([R, CALL], 3);
    expect(kinds(h.sw.commit())).toEqual(["close:true"]);
    expect(h.sw.commit()).toEqual([]);
    h.hands([R, CALL], 5);
    expect(h.sw.active).toBe(false);
  });

  it("la pose en la mano que apunta también abre", () => {
    const h = new Harness();
    h.hands([{ ...R, pose: "call" }, L], 3);
    expect(h.sw.active).toBe(true);
    expect(h.holder).toBe(0);
  });

  it("si se pierde la mano del selector, cancela (nunca queda Alt apretado)", () => {
    const h = new Harness();
    h.hands([R, CALL], 3);
    h.hands([R], Math.ceil(LOST_MS / FRAME_MS) + 2);
    expect(kinds(h.log)).toEqual(["switcherOpen", "close:false"]);
  });

  it("cancel() cierra con Esc solo si estaba abierto", () => {
    const h = new Harness();
    expect(h.sw.cancel()).toEqual([]);
    h.hands([CALL], 3);
    expect(kinds(h.sw.cancel())).toEqual(["close:false"]);
  });

  it("no se abre con un botón apretado ni con una mano que no está permitida", () => {
    const h = new Harness();
    h.canOpen = false;
    h.hands([CALL], 6);
    expect(h.log).toEqual([]);
    h.canOpen = true;
    h.hands([L], 2);
    h.allowed = (i) => i === 0; // solo la primera mano puede abrirlo
    h.hands([R, CALL], 6);
    expect(h.log).toEqual([]);
  });

  it("abierto sin toques con una sola mano se cancela solo; no se reabre hasta soltar la pose", () => {
    const h = new Harness();
    h.hands([CALL], 3);
    h.hands([CALL], Math.ceil(IDLE_CANCEL_MS / FRAME_MS) + 3);
    expect(kinds(h.log)).toEqual(["switcherOpen", "close:false"]);
    h.hands([CALL], 5);
    expect(kinds(h.log)).toEqual(["switcherOpen", "close:false"]);
    h.hands([L], 2);
    h.hands([CALL], 3);
    expect(kinds(h.log)).toEqual(["switcherOpen", "close:false", "switcherOpen"]);
  });

  it("con la otra mano a la vista no se cancela por inactividad (está apuntando)", () => {
    const h = new Harness();
    h.hands([R, CALL], 3);
    h.hands([R, CALL], Math.ceil(IDLE_CANCEL_MS / FRAME_MS) + 3);
    expect(h.sw.active).toBe(true);
  });
});
