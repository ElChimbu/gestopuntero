import { describe, expect, it } from "vitest";
import { miniCamFrame, MiniCamThrottle, type MiniCamInput } from "../miniCam";

const RECT = { left: 0.3, top: 0.3, right: 0.7, bottom: 0.7 };
const base: MiniCamInput = {
  active: true,
  state: "pointing",
  handVisible: true,
  pointer: { x: 0.5, y: 0.5 },
  rect: RECT,
  aspect: 16 / 9,
  hands: 1,
};

describe("mini-cámara: cuadro", () => {
  it("marca el modo según el estado del motor y del control", () => {
    expect(miniCamFrame(base).mode).toBe("point");
    expect(miniCamFrame({ ...base, state: "pinching" }).mode).toBe("press");
    expect(miniCamFrame({ ...base, state: "dragging" }).mode).toBe("press");
    expect(miniCamFrame({ ...base, state: "scrolling" }).mode).toBe("scroll");
    expect(miniCamFrame({ ...base, handVisible: false }).mode).toBe("search");
    // en pausa no importa lo que haga la mano
    expect(miniCamFrame({ ...base, active: false, state: "pinching" }).mode).toBe("off");
  });

  it("sin mano no hay punto; fuera del área calibrada lo avisa", () => {
    expect(miniCamFrame({ ...base, handVisible: false }).p).toBeNull();
    expect(miniCamFrame(base).out).toBe(false);
    expect(miniCamFrame({ ...base, pointer: { x: 0.75, y: 0.5 } }).out).toBe(true);
    expect(miniCamFrame({ ...base, pointer: { x: 0.5, y: 0.2 } }).out).toBe(true);
  });

  it("sin proporción conocida usa 4:3", () => {
    expect(miniCamFrame({ ...base, aspect: null }).aspect).toBeCloseTo(4 / 3);
  });
});

describe("mini-cámara: qué cuadros se mandan", () => {
  it("omite los que no cambian nada visible, pero manda uno por segundo igual", () => {
    const th = new MiniCamThrottle();
    const f = miniCamFrame(base);
    expect(th.shouldSend(f, 0)).toBe(true);
    expect(th.shouldSend(miniCamFrame(base), 70)).toBe(false);
    // temblor por debajo del umbral
    expect(th.shouldSend(miniCamFrame({ ...base, pointer: { x: 0.5005, y: 0.5 } }), 140)).toBe(false);
    expect(th.shouldSend(miniCamFrame(base), 1000)).toBe(true);
  });

  it("manda enseguida un movimiento, un cambio de modo o de área", () => {
    const th = new MiniCamThrottle();
    th.shouldSend(miniCamFrame(base), 0);
    expect(th.shouldSend(miniCamFrame({ ...base, pointer: { x: 0.52, y: 0.5 } }), 70)).toBe(true);
    expect(th.shouldSend(miniCamFrame({ ...base, pointer: { x: 0.52, y: 0.5 }, state: "pinching" }), 140)).toBe(true);
    expect(
      th.shouldSend(miniCamFrame({ ...base, pointer: { x: 0.52, y: 0.5 }, state: "pinching", rect: { ...RECT, left: 0.25 } }), 210),
    ).toBe(true);
    expect(th.shouldSend(miniCamFrame({ ...base, handVisible: false }), 280)).toBe(true);
  });

  it("después de reset el próximo cuadro sale aunque sea igual", () => {
    const th = new MiniCamThrottle();
    th.shouldSend(miniCamFrame(base), 0);
    th.reset();
    expect(th.shouldSend(miniCamFrame(base), 70)).toBe(true);
  });
});
