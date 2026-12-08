import { describe, expect, it } from "vitest";
import { computeFeatures, rectFromCorners } from "../features";
import { GestureEngine } from "../gestureEngine";
import { IDLE_CANCEL_MS, STEP_PALMS } from "../switcher";
import type { Action, EngineConfig } from "../types";
import { synthHand, type SynthOptions } from "./synthHand";

const FRAME_MS = 70; // 14 fps, la PC objetivo
const ASPECT = 4 / 3;

class Harness {
  t = 1000;
  readonly engine: GestureEngine;
  readonly log: Action[] = [];
  state = "";

  constructor(cfg: Partial<EngineConfig> = {}) {
    this.engine = new GestureEngine({ windowSwitch: true, ...cfg }, rectFromCorners({ x: 0.3, y: 0.3 }, { x: 0.7, y: 0.7 }));
    this.log.push(...this.engine.setEnabled(true));
  }

  hand(o: SynthOptions | null, n = 1): Action[] {
    const out: Action[] = [];
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      const r = this.engine.update(o ? synthHand(o) : null, this.t);
      out.push(...r.actions);
      this.state = r.state;
    }
    this.log.push(...out);
    return out;
  }
}

const CENTER = { x: 0.5, y: 0.5 };
const CALL = { ...CENTER, pose: "call" as const };
const kinds = (a: Action[]) => a.map((x) => (x.type === "switcherStep" ? `step:${x.dir}` : x.type === "switcherClose" ? `close:${x.accept}` : x.type));
const switcherOnly = (a: Action[]) => kinds(a).filter((k) => k.startsWith("switcher") || k.startsWith("step") || k.startsWith("close"));

/** desplazamiento en x de la imagen (sin espejar) para `steps` ventanas */
function dxFor(steps: number): number {
  const f = computeFeatures(synthHand(CALL), 0.2)!;
  return (steps * STEP_PALMS * f.palmLength) / ASPECT;
}

describe("pose «llamame» 🤙", () => {
  it("se reconoce, también con la mano algo girada, y no se confunde con las otras", () => {
    const is = (o: SynthOptions) => computeFeatures(synthHand(o), 0.2)!.callPose;
    expect(is(CALL)).toBe(true);
    expect(is({ ...CALL, yaw: 20 })).toBe(true);
    expect(is({ ...CALL, roll: -15 })).toBe(true);
    for (const pose of ["point", "open", "fist", "L"] as const) expect(is({ ...CENTER, pose })).toBe(false);
  });
});

describe("cambiar de ventana", () => {
  it("apagado por defecto: la pose no hace nada", () => {
    const h = new Harness({ windowSwitch: false });
    h.hand(CENTER, 4);
    expect(switcherOnly(h.hand(CALL, 10))).toEqual([]);
  });

  it("sostener abre el selector una vez, el cursor no se mueve y abrir la mano elige", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    const open = h.hand(CALL, 6);
    expect(switcherOnly(open)).toEqual(["switcherOpen"]);
    expect(h.state).toBe("switching");
    expect(open.filter((a) => a.type === "move")).toEqual([]);
    const close = h.hand({ ...CENTER, pose: "open" }, 3);
    expect(switcherOnly(close)).toEqual(["close:true"]);
    expect(h.state).toBe("pointing");
  });

  it("mostrar y soltar enseguida es un Alt + Tab común", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 2);
    h.hand(CENTER, 3);
    expect(switcherOnly(h.log)).toEqual(["switcherOpen", "close:true"]);
  });

  it("mover la mano de costado recorre de a una ventana, hacia los dos lados", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    const d = dxFor(2.2);
    // la imagen no está espejada: bajar x es mover la mano hacia la derecha de la pantalla
    for (let i = 1; i <= 8; i++) h.hand({ ...CALL, x: 0.5 - (d * i) / 8 });
    expect(switcherOnly(h.log).filter((k) => k.startsWith("step"))).toEqual(["step:next", "step:next"]);
    for (let i = 7; i >= 0; i--) h.hand({ ...CALL, x: 0.5 - (d * i) / 8 });
    expect(switcherOnly(h.log).filter((k) => k.startsWith("step"))).toEqual([
      "step:next",
      "step:next",
      "step:prev",
      "step:prev",
    ]);
  });

  it("un temblor de la mano no salta de ventana", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    const d = dxFor(0.6);
    for (let i = 0; i < 20; i++) h.hand({ ...CALL, x: 0.5 + (i % 2 ? d : -d) });
    expect(switcherOnly(h.log).filter((k) => k.startsWith("step"))).toEqual([]);
  });

  it("cerrar el puño cancela, y ese puño no arranca un scroll", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    const out = h.hand({ ...CENTER, pose: "fist" }, 12);
    expect(switcherOnly(out)).toEqual(["close:false"]);
    expect(h.state).not.toBe("scrolling");
    expect(out.filter((a) => a.type === "scroll" || a.type === "hscroll")).toEqual([]);
  });

  it("si se pierde la mano, cancela (nunca queda Alt apretado)", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    expect(switcherOnly(h.hand(null, 6))).toEqual(["close:false"]);
  });

  it("al pausar el control con el selector abierto, cancela", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    expect(switcherOnly(h.engine.setEnabled(false))).toEqual(["close:false"]);
  });

  it("al apagar la opción con el selector abierto, cancela", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    h.engine.setConfig({ windowSwitch: false });
    expect(switcherOnly(h.hand(CALL))).toEqual(["close:false"]);
    expect(h.state).toBe("pointing");
  });

  it("abierto y quieto mucho tiempo se cancela solo, y no se reabre hasta soltar la pose", () => {
    const h = new Harness();
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    h.hand(CALL, Math.ceil(IDLE_CANCEL_MS / FRAME_MS) + 3);
    expect(switcherOnly(h.log)).toEqual(["switcherOpen", "close:false"]);
    h.hand(CENTER, 3);
    h.hand(CALL, 3);
    expect(switcherOnly(h.log)).toEqual(["switcherOpen", "close:false", "switcherOpen"]);
  });

  it("no hace clics mientras está abierto ni se abre en medio de un arrastre", () => {
    const h = new Harness({ clickMode: "pinch" });
    h.hand(CENTER, 6);
    h.hand(CALL, 3);
    h.hand({ ...CALL, pinch: 0.1 }, 4);
    expect(h.log.some((a) => a.type === "leftDown")).toBe(false);
    h.hand({ ...CENTER, pose: "open" }, 3);

    const d = new Harness({ clickMode: "pinch" });
    d.hand({ ...CENTER, pinch: 1.2 }, 6);
    // la pinza se cierra de a poco, como una mano real
    for (const p of [0.9, 0.6, 0.35, 0.15]) d.hand({ ...CENTER, pinch: p });
    d.hand({ ...CENTER, pinch: 0.15 }, 3);
    expect(d.engine.isButtonDown).toBe(true);
    d.hand(CALL, 4);
    expect(switcherOnly(d.log)).toEqual([]);
  });
});
