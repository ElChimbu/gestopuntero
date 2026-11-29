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
