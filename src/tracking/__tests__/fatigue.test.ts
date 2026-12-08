import { describe, expect, it } from "vitest";
import { FATIGUE_MS, FATIGUE_REPEAT_MS, FatigueMonitor, REST_MS } from "../fatigue";

function run(m: FatigueMonitor, visible: boolean, ms: number, t0: number): { t: number; warns: number } {
  let warns = 0;
  let t = t0;
  for (let e = 0; e < ms; e += 500) {
    t += 500;
    if (m.update(visible, t)) warns++;
  }
  return { t, warns };
}

describe("aviso de cansancio del brazo", () => {
  it("avisa después de un rato largo de uso seguido, y después cada tanto", () => {
    const m = new FatigueMonitor();
    let r = run(m, true, FATIGUE_MS - 5000, 0);
    expect(r.warns).toBe(0);
    r = run(m, true, 10_000, r.t);
    expect(r.warns).toBe(1);
    expect(m.minutes).toBe(10);
    r = run(m, true, FATIGUE_REPEAT_MS, r.t);
    expect(r.warns).toBe(1);
  });

  it("bajar la mano un rato cuenta como descanso; perderla unos segundos no", () => {
    const m = new FatigueMonitor();
    let r = run(m, true, FATIGUE_MS - 60_000, 0);
    r = run(m, false, 20_000, r.t); // la bajó un momento
    r = run(m, true, 70_000, r.t);
    expect(r.warns).toBe(1);

    const n = new FatigueMonitor();
    r = run(n, true, FATIGUE_MS - 60_000, 0);
    r = run(n, false, REST_MS + 1000, r.t); // descansó
    r = run(n, true, 120_000, r.t);
    expect(r.warns).toBe(0);
  });
});
