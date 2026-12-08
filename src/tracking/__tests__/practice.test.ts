import { describe, expect, it } from "vitest";
import type { Action, EngineState } from "../../engine/types";
import { PracticeSession, type PracticeOptions } from "../practice";

const ALL: PracticeOptions = { clickMode: "both", middleClick: true, rightClick: true, clap: true, frame: true };

class Feed {
  t = 0;
  constructor(readonly p: PracticeSession) {}
  go(n: number, o: { pinch?: number | null; state?: EngineState; actions?: Action[]; visible?: boolean } = {}) {
    let r = {};
    for (let i = 0; i < n; i++) {
      this.t += 33;
      r = this.p.frame({
        t: this.t,
        handVisible: o.visible ?? true,
        pinch: o.pinch === undefined ? 1.2 : o.pinch,
        state: o.state ?? "pointing",
        actions: o.actions ?? [],
      });
    }
    return r as { suggestedClose?: number };
  }
}

describe("práctica guiada", () => {
  it("arma los pasos según la configuración", () => {
    expect(new PracticeSession(ALL).steps.map((s) => s.id)).toEqual([
      "open", "pinchHold", "pinchClick", "snap", "middle", "right", "fist", "clap", "frame",
    ]);
    const min = new PracticeSession({ clickMode: "snap", middleClick: false, rightClick: false, clap: false, frame: false });
    expect(min.steps.map((s) => s.id)).toEqual(["open", "pinchHold", "snap", "fist"]);
    // deslizar solo se practica si está activado (viene apagado por defecto)
    expect(new PracticeSession({ ...ALL, swipe: false }).steps.some((s) => s.id === "swipe")).toBe(false);
    expect(new PracticeSession({ ...ALL, swipe: true }).steps.some((s) => s.id === "swipe")).toBe(true);
  });

  it("cambiar de ventana: se practica solo si está activado y pide recorrer antes de elegir", () => {
    expect(new PracticeSession(ALL).steps.some((s) => s.id === "window")).toBe(false);
    const p = new PracticeSession({ ...ALL, windowSwitch: true, only: ["window"] });
    expect(p.current?.id).toBe("window");
    const f = new Feed(p);
    // Alt + Tab rápido, sin recorrer: todavía no cuenta
    f.go(1, { actions: [{ type: "switcherOpen" }] });
    f.go(1, { actions: [{ type: "switcherClose", accept: true }] });
    expect(p.current?.id).toBe("window");
    // cancelar con el puño tampoco
    f.go(1, { actions: [{ type: "switcherOpen" }] });
    f.go(1, { actions: [{ type: "switcherStep", dir: "next" }] });
    f.go(1, { actions: [{ type: "switcherClose", accept: false }] });
    expect(p.current?.id).toBe("window");
    f.go(1, { actions: [{ type: "switcherOpen" }] });
    f.go(1, { actions: [{ type: "switcherStep", dir: "next" }] });
    f.go(1, { actions: [{ type: "switcherClose", accept: true }] });
    expect(p.current).toBeNull();
  });

  it("perilla de volumen: se practica solo si está activada y pide girar antes de soltar", () => {
    expect(new PracticeSession(ALL).steps.some((s) => s.id === "volume")).toBe(false);
    const p = new PracticeSession({ ...ALL, volumeKnob: true, only: ["volume"] });
    expect(p.current?.id).toBe("volume");
    const f = new Feed(p);
    // agarrar y soltar sin girar: no cuenta
    f.go(3, { state: "knob" });
    f.go(2, { state: "pointing" });
    expect(p.current?.id).toBe("volume");
    f.go(2, { state: "knob" });
    f.go(1, { state: "knob", actions: [{ type: "volume", steps: 1 }] });
    f.go(1, { state: "knob" });
    expect(p.current?.id).toBe("volume");
    f.go(1, { state: "pointing" });
    expect(p.current).toBeNull();
  });

  it("mide la mano abierta y la pinza y sugiere una sensibilidad a medida", () => {
    const p = new PracticeSession(ALL);
    const f = new Feed(p);
    f.go(45, { pinch: 1.1 });
    expect(p.current?.id).toBe("pinchHold");
    // esta persona junta los dedos "a medias": la relación no baja de ~0.3
    let sug: number | undefined;
    for (let i = 0; i < 40; i++) sug = f.go(1, { pinch: 0.28 + (i % 5) * 0.01 }).suggestedClose ?? sug;
    expect(sug).toBeGreaterThan(0.34);
    expect(sug).toBeLessThanOrEqual(0.45);
    expect(p.current?.id).toBe("pinchClick");
  });

  it("una pinza muy firme deja la sensibilidad baja y siempre por debajo de la mano abierta", () => {
    const p = new PracticeSession(ALL);
    const f = new Feed(p);
    f.go(45, { pinch: 0.7 }); // mano abierta con el pulgar bastante cerca
    let sug: number | undefined;
    for (let i = 0; i < 40; i++) sug = f.go(1, { pinch: 0.1 }).suggestedClose ?? sug;
    expect(sug).toBeGreaterThanOrEqual(0.2);
    expect(sug! + 0.16).toBeLessThan(0.7);
  });

  it("cada gesto se reconoce por lo que hace el motor", () => {
    const p = new PracticeSession(ALL);
    const f = new Feed(p);
    f.go(45, { pinch: 1.1 });
    f.go(40, { pinch: 0.15 });
    // dos clics con pinza
    for (let k = 0; k < 2; k++) {
      f.go(3, { state: "pinching", actions: [{ type: "leftDown", x: 0.5, y: 0.5 }] });
      f.go(3, { state: "pointing", actions: [{ type: "leftUp" }] });
    }
    expect(p.current?.id).toBe("snap");
    f.go(2, { actions: [{ type: "leftDown", x: 0.5, y: 0.5 }, { type: "leftUp" }] });
    expect(p.current?.id).toBe("middle");
    f.go(1, { actions: [{ type: "middleClick", x: 0.5, y: 0.5 }] });
    f.go(1, { actions: [{ type: "rightClick", x: 0.5, y: 0.5 }] });
    expect(p.current?.id).toBe("fist");
    f.go(5, { state: "scrolling", actions: [{ type: "scroll", delta: -120 }] });
    expect(p.current?.id).toBe("fist"); // termina al abrir la mano
    f.go(1);
    f.go(1, { actions: [{ type: "mediaToggle" }] });
    f.go(1, { actions: [{ type: "fullscreenToggle" }] });
    expect(p.finished).toBe(true);
    expect(p.steps.every((s) => s.status === "done")).toBe(true);
  });

  it("se puede saltar un paso y el consejo aparece si tarda", () => {
    const p = new PracticeSession(ALL);
    const f = new Feed(p);
    f.go(10, { visible: false, pinch: null });
    expect(p.showHint(f.t)).toBe(false);
    f.go(500, { visible: false, pinch: null });
    expect(p.showHint(f.t)).toBe(true);
    p.skip();
    expect(p.steps[0].status).toBe("skipped");
    expect(p.current?.id).toBe("pinchHold");
  });
});

describe("gatillo y prueba de precisión", () => {
  it("en modo pistola se practica el gatillo y no la pinza ni el chasquido", () => {
    const ids = new PracticeSession({ ...ALL, clickMode: "pistol" }).steps.map((s) => s.id);
    expect(ids).toContain("pistol");
    expect(ids).not.toContain("pinchHold");
    expect(ids).not.toContain("pinchClick");
    expect(ids).not.toContain("snap");
    // la prueba de precisión no está en el recorrido normal
    expect(new PracticeSession(ALL).steps.some((s) => s.id === "precision")).toBe(false);
  });

  /** Cursor quieto en `aim` con un temblor chico, clic en `click`; repetido `n` veces. */
  function clicks(p: PracticeSession, n: number, aim: { x: number; y: number }, click: { x: number; y: number }) {
    let t = 0;
    for (let k = 0; k < n; k++) {
      for (let i = 0; i < 20; i++) {
        t += 70;
        const j = (i % 2 ? 1 : -1) * 0.001; // ±0,001 del alto ≈ ±1 px en 1080
        p.frame({ t, handVisible: true, pinch: 1.2, state: "pointing", actions: [], cursor: { x: aim.x, y: aim.y + j } });
      }
      t += 70;
      p.frame({
        t,
        handVisible: true,
        pinch: 0.15,
        state: "pinching",
        actions: [{ type: "leftDown", x: click.x, y: click.y }],
        cursor: click,
      });
    }
  }

  it("mide en píxeles cuánto se corre el clic del punto donde estaba quieto el cursor", () => {
    const p = new PracticeSession({ ...ALL, only: ["precision"], desktopPx: { w: 1920, h: 1080 } });
    expect(p.steps.map((s) => s.id)).toEqual(["precision"]);
    // clic 6 px a la derecha (6 / 1920 del ancho)
    clicks(p, 5, { x: 0.5, y: 0.5 }, { x: 0.5 + 6 / 1920, y: 0.5 });
    expect(p.finished).toBe(true);
    const r = p.measure.precision!;
    expect(r.clicks).toBe(5);
    expect(r.medianPx).toBeCloseTo(6, 0);
    expect(r.worstPx).toBeCloseTo(6, 0);
    expect(r.jitterPx).toBeLessThan(2);
    // error ~6 px (más el ±1 px del temblor) ⇒ hace falta un ícono de 12–14 px para caer adentro
    expect(r.targetPx).toBeGreaterThanOrEqual(12);
    expect(r.targetPx).toBeLessThanOrEqual(14);
  });

  it("un clic sin cursor quieto antes (mano recién aparecida) no cuenta", () => {
    const p = new PracticeSession({ ...ALL, only: ["precision"] });
    p.frame({ t: 100, handVisible: true, pinch: 0.15, state: "pinching", actions: [{ type: "leftDown", x: 0.5, y: 0.5 }], cursor: { x: 0.5, y: 0.5 } });
    expect(p.steps[0].count).toBe(0);
    expect(p.measure.precision).toBeUndefined();
  });
});
