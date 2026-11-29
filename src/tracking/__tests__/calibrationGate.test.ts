import { describe, expect, it } from "vitest";
import { cursorBusy, DeferredCalibration } from "../calibrationGate";
import type { CalibrationRect } from "../../engine/types";

const R = (left: number): CalibrationRect => ({ left, right: left + 0.4, top: 0.3, bottom: 0.7 });

describe("calibración pospuesta con el cursor ocupado", () => {
  it("el cursor está ocupado con el botón apretado, en pinza, arrastre o scroll", () => {
    expect(cursorBusy("pointing", false)).toBe(false);
    expect(cursorBusy("searching", false)).toBe(false);
    expect(cursorBusy("paused", false)).toBe(false);
    expect(cursorBusy("pinching", false)).toBe(true); // modo chasquido: pinza sin botón todavía
    expect(cursorBusy("dragging", true)).toBe(true);
    expect(cursorBusy("scrolling", false)).toBe(true);
    expect(cursorBusy("pointing", true)).toBe(true);
  });

  it("con el cursor libre se aplica enseguida", () => {
    const applied: (CalibrationRect | null)[] = [];
    const g = new DeferredCalibration((r) => applied.push(r));
    g.offer(R(0.3), false);
    expect(applied).toEqual([R(0.3)]);
    expect(g.hasPending).toBe(false);
  });

  it("en plena pinza espera y se aplica en el primer cuadro libre; la última gana", () => {
    const applied: (CalibrationRect | null)[] = [];
    const g = new DeferredCalibration((r) => applied.push(r));
    g.offer(R(0.3), true); // corrimiento automático justo cuando empieza la pinza
    g.offer(R(0.25), true); // otra calibración (manual o de perfil) la reemplaza
    g.flush(true);
    g.flush(true);
    expect(applied).toEqual([]);
    g.flush(false);
    expect(applied).toEqual([R(0.25)]);
    g.flush(false);
    expect(applied).toHaveLength(1);
  });

  it("una calibración null (área por defecto) también reemplaza a la pendiente", () => {
    const applied: (CalibrationRect | null)[] = [];
    const g = new DeferredCalibration((r) => applied.push(r));
    g.offer(R(0.3), true);
    g.offer(null, true);
    g.flush(false);
    expect(applied).toEqual([null]);
  });

  it("una calibración con el cursor libre descarta la pendiente vieja", () => {
    const applied: (CalibrationRect | null)[] = [];
    const g = new DeferredCalibration((r) => applied.push(r));
    g.offer(R(0.3), true);
    g.offer(R(0.2), false);
    g.flush(false);
    expect(applied).toEqual([R(0.2)]);
  });
});
