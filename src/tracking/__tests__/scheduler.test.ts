import { describe, expect, it } from "vitest";
import { DetectorScheduler, Doze } from "../scheduler";

describe("búsqueda de la segunda mano", () => {
  it("con una sola mano, el reconocedor de dos manos corre ~1 de cada 5 cuadros", () => {
    const s = new DetectorScheduler();
    let two = 0;
    for (let t = 0; t < 3000; t += 33) {
      const w = s.pick(t);
      if (w === "two") two++;
      s.report(w, 1, t);
    }
    expect(two).toBeGreaterThanOrEqual(18);
    expect(two).toBeLessThanOrEqual(22); // 3 s / 150 ms = 20
  });

  it("al ver dos manos sigue con dos en todos los cuadros mientras las vea, y 1,5 s más", () => {
    const s = new DetectorScheduler();
    const seq: string[] = [];
    for (let t = 0; t < 4000; t += 33) {
      const w = s.pick(t);
      seq.push(w);
      s.report(w, t < 2000 ? 2 : 1, t);
    }
    const firstTwo = seq.indexOf("two");
    const during = seq.slice(firstTwo, Math.floor(2000 / 33));
    expect(during.every((w) => w === "two")).toBe(true);
    const after = seq.slice(Math.ceil(3600 / 33));
    expect(after.filter((w) => w === "one").length).toBeGreaterThan(after.length / 2);
  });

  it("sin gestos de dos manos solo corre el de una", () => {
    const s = new DetectorScheduler();
    s.twoEnabled = false;
    for (let t = 0; t < 1000; t += 33) expect(s.pick(t)).toBe("one");
  });

  it("con la mano fija y otra mano a la vista busca con el de dos un rato", () => {
    const s = new DetectorScheduler();
    s.pick(0);
    s.boost(10);
    for (let t = 33; t < 1500; t += 33) expect(s.pick(t)).toBe("two");
    expect(s.twoMode(1600)).toBe(false);
    s.twoEnabled = false;
    s.boost(2000);
    expect(s.pick(2033)).toBe("one");
  });
});

describe("modo reposo", () => {
  it("sin mano 2 min pasa a 5 cuadros por segundo y vuelve al ver una mano", () => {
    const d = new Doze();
    let processed = 0;
    for (let t = 0; t < 120_000; t += 33) if (d.shouldProcess(t)) processed++;
    expect(d.dozing).toBe(false);
    processed = 0;
    for (let t = 120_000; t < 130_000; t += 33) {
      if (d.shouldProcess(t)) {
        processed++;
        d.report(false, t);
      }
    }
    expect(d.dozing).toBe(true);
    expect(processed).toBeGreaterThanOrEqual(45);
    expect(processed).toBeLessThanOrEqual(52); // ~5 por segundo durante 10 s
    // aparece la mano: el próximo cuadro procesado la ve y vuelve al ritmo normal
    let t = 130_000;
    while (!d.shouldProcess(t)) t += 33;
    d.report(true, t);
    expect(d.dozing).toBe(false);
    expect(d.shouldProcess(t + 33)).toBe(true);
    expect(d.shouldProcess(t + 66)).toBe(true);
  });

  it("activar el control lo despierta", () => {
    const d = new Doze(1000);
    d.shouldProcess(0);
    d.shouldProcess(2000);
    expect(d.dozing).toBe(true);
    d.wake(2000);
    expect(d.shouldProcess(2033)).toBe(true);
    expect(d.dozing).toBe(false);
  });
});
