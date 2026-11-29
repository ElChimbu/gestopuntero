import { describe, expect, it } from "vitest";
import { RecoveryPolicy } from "../recovery";

describe("recuperación automática", () => {
  it("una cámara que deja de enviar cuadros 3 s se reinicia, con esperas crecientes", () => {
    const p = new RecoveryPolicy(0);
    const actions: (string | null)[] = [];
    for (let s = 1; s <= 60; s++) actions.push(p.stats(0, true, s * 1000));
    const at = actions.flatMap((a, i) => (a ? [i + 1] : []));
    expect(at[0]).toBe(3); // primer reinicio a los 3 s
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(10); // después espera ≥10 s
    expect(at[2] - at[1]).toBeGreaterThanOrEqual(30);
    expect(actions.filter(Boolean).every((a) => a === "restartCamera")).toBe(true);
  });

  it("una cámara que funciona no se toca", () => {
    const p = new RecoveryPolicy(0);
    for (let s = 1; s <= 30; s++) expect(p.stats(30, true, s * 1000)).toBeNull();
  });

  it("un worker que deja de responder se reinicia una vez y espera antes de reintentar", () => {
    const p = new RecoveryPolicy(0);
    p.workerMessage(1000);
    expect(p.tick(5000, true, false)).toBeNull();
    expect(p.tick(8000, true, false)).toBe("restartWorker");
    expect(p.tick(10000, true, false)).toBeNull();
    expect(p.tick(16000, true, false)).toBeNull(); // dentro de la espera de 10 s
    expect(p.tick(19000, true, false)).toBe("restartWorker");
  });

  it("una cámara desconectada u ocupada se reintenta sola cada vez más espaciado", () => {
    const p = new RecoveryPolicy(0);
    const retries: number[] = [];
    for (let t = 0; t <= 120_000; t += 1000) {
      p.workerMessage(t);
      if (p.tick(t, true, true) === "retryCamera") retries.push(t);
    }
    expect(retries[0]).toBe(5000);
    expect(retries.length).toBeGreaterThanOrEqual(3);
    expect(retries[2] - retries[1]).toBeGreaterThan(retries[1] - retries[0]);
    // al volver a funcionar se reinicia el contador
    expect(p.tick(121_000, true, false)).toBeNull();
  });

  it("tras un minuto sano se olvidan los intentos anteriores", () => {
    const p = new RecoveryPolicy(0);
    let t = 0;
    for (; t <= 3000; t += 1000) p.stats(0, true, t); // primer reinicio
    for (t = 4000; t <= 70_000; t += 1000) p.stats(30, true, t); // sano
    const again: (string | null)[] = [];
    for (t = 71_000; t <= 74_000; t += 1000) again.push(p.stats(0, true, t));
    expect(again.filter(Boolean)).toHaveLength(1); // vuelve a reiniciar a los 3 s, sin espera larga
  });
});
