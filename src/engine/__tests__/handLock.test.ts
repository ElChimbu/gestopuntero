import { describe, expect, it } from "vitest";
import { CLAIM_MS, DENY_MS, HandLock, LOST_MS, type LockCandidate } from "../handLock";

const FRAME = 70; // 14 fps, la PC objetivo

const hand = (x: number, y: number, o: Partial<LockCandidate> = {}): LockCandidate => ({
  handedness: "Right",
  anchor: { x, y },
  size: 0.2,
  open: true,
  ...o,
});

/** corre cuadros con las manos que devuelve `at(t)` y entrega el último resultado */
function run(lock: HandLock, from: number, ms: number, at: (t: number) => LockCandidate[]) {
  let r = lock.update(at(from), "auto", from);
  for (let t = from + FRAME; t <= from + ms; t += FRAME) r = lock.update(at(t), "auto", t);
  return r;
}

describe("mano fija", () => {
  it("nadie controla hasta mostrar la palma abierta y quieta un segundo", () => {
    const lock = new HandLock();
    const half = run(lock, 0, CLAIM_MS / 2, () => [hand(0.5, 0.5)]);
    expect(half.index).toBe(-1);
    expect(half.state).toBe("waiting");
    expect(half.progress).toBeGreaterThan(0.3);
    const done = run(lock, CLAIM_MS / 2 + FRAME, CLAIM_MS, () => [hand(0.5, 0.5)]);
    expect(lock.state).toBe("locked");
    expect(done.index).toBe(0);
  });

  it("devuelve el evento de toma de control una sola vez", () => {
    const lock = new HandLock();
    const events: string[] = [];
    for (let t = 0; t <= 2 * CLAIM_MS; t += FRAME) {
      const r = lock.update([hand(0.5, 0.5)], "auto", t);
      if (r.event) events.push(r.event);
    }
    expect(events).toEqual(["claimed"]);
  });

  it("mover la mano o cerrarla reinicia el reclamo", () => {
    const lock = new HandLock();
    const moving = run(lock, 0, 2 * CLAIM_MS, (t) => [hand(0.2 + t / 4000, 0.5)]);
    expect(moving.state).toBe("waiting");
    const fist = run(lock, 3000, 2 * CLAIM_MS, () => [hand(0.5, 0.5, { open: false })]);
    expect(fist.state).toBe("waiting");
    expect(fist.progress).toBe(0);
  });

  it("con la mano fija, la de otra persona no toma el control aunque sea más grande", () => {
    const lock = new HandLock();
    run(lock, 0, CLAIM_MS + FRAME, () => [hand(0.3, 0.5)]);
    const r = run(lock, 2000, 1500, (t) => [hand(0.8, 0.4, { size: 0.3 }), hand(0.3 + (t - 2000) / 10000, 0.5)]);
    expect(r.index).toBe(1);
    expect(r.intruder).toBe(true);
  });

  it("una mano cerca pero de otro tamaño (otra persona más atrás) se ignora", () => {
    const lock = new HandLock();
    run(lock, 0, CLAIM_MS + FRAME, () => [hand(0.5, 0.5)]);
    const r = lock.update([hand(0.52, 0.5, { size: 0.08 })], "auto", 1500);
    expect(r.index).toBe(-1);
    expect(r.state).toBe("locked");
  });

  it("si la mano se va un momento y vuelve, sigue teniendo el control", () => {
    const lock = new HandLock();
    run(lock, 0, CLAIM_MS + FRAME, () => [hand(0.5, 0.5)]);
    const gone = run(lock, 1200, 1500, () => []);
    expect(gone.state).toBe("locked");
    expect(gone.index).toBe(-1);
    const back = lock.update([hand(0.65, 0.55)], "auto", 2800);
    expect(back.index).toBe(0);
  });

  it("perdida más de unos segundos, se suelta y otra persona puede reclamar", () => {
    const lock = new HandLock();
    run(lock, 0, CLAIM_MS + FRAME, () => [hand(0.3, 0.5)]);
    let lost = false;
    for (let t = 1200; t <= 1200 + LOST_MS + 200; t += FRAME) {
      const r = lock.update([hand(0.8, 0.5, { size: 0.3, open: false })], "auto", t);
      expect(r.index).toBe(-1);
      if (r.event === "lost") lost = true;
    }
    expect(lost).toBe(true);
    expect(lock.state).toBe("waiting");
    run(lock, 5000, CLAIM_MS + FRAME, () => [hand(0.8, 0.5, { size: 0.3 })]);
    expect(lock.state).toBe("locked");
  });

  it("con dos palmas abiertas reclama la más grande", () => {
    const lock = new HandLock();
    const r = run(lock, 0, CLAIM_MS + FRAME, () => [hand(0.2, 0.5, { size: 0.1 }), hand(0.7, 0.5, { size: 0.22 })]);
    expect(r.index).toBe(1);
  });

  it("con una mano preferida, la otra no puede reclamar", () => {
    const lock = new HandLock();
    for (let t = 0; t <= 2 * CLAIM_MS; t += FRAME) lock.update([hand(0.5, 0.5, { handedness: "Left" })], "Right", t);
    expect(lock.state).toBe("waiting");
  });

  it("con portero, el reclamo espera su respuesta y solo el aceptado toma el control", () => {
    const lock = new HandLock();
    let answer: "ok" | "no" | "pending" = "pending";
    const seen: number[] = [];
    const gate = (_i: number, _p: number, id: number) => {
      seen.push(id);
      return answer;
    };
    for (let t = 0; t <= 2 * CLAIM_MS; t += FRAME) lock.update([hand(0.5, 0.5)], "auto", t, gate);
    expect(lock.state).toBe("waiting");
    answer = "ok";
    const r = lock.update([hand(0.5, 0.5)], "auto", 2 * CLAIM_MS + FRAME, gate);
    expect(r.event).toBe("claimed");
    expect(new Set(seen).size).toBe(1); // un solo reclamo, sin reinicios
  });

  it("si el portero rechaza, avisa una vez y nadie puede reclamar por un rato", () => {
    const lock = new HandLock();
    let calls = 0;
    const gate = () => {
      calls++;
      return "no" as const;
    };
    const events: string[] = [];
    for (let t = 0; t < DENY_MS; t += FRAME) {
      const r = lock.update([hand(0.5, 0.5)], "auto", t, gate);
      if (r.event) events.push(r.event);
    }
    expect(events).toEqual(["denied"]);
    expect(calls).toBe(1); // durante la espera no se vuelve a consultar
    expect(lock.state).toBe("waiting");
  });

  it("al reiniciar el reclamo el portero recibe otro número de reclamo", () => {
    const lock = new HandLock();
    const ids = new Set<number>();
    const gate = (_i: number, _p: number, id: number) => {
      ids.add(id);
      return "pending" as const;
    };
    lock.update([hand(0.3, 0.5)], "auto", 0, gate);
    lock.update([hand(0.5, 0.5)], "auto", FRAME, gate); // se movió: reclamo nuevo
    expect(ids.size).toBe(2);
  });

  it("reset vuelve a pedir el reclamo", () => {
    const lock = new HandLock();
    run(lock, 0, CLAIM_MS + FRAME, () => [hand(0.5, 0.5)]);
    lock.reset();
    expect(lock.update([hand(0.5, 0.5)], "auto", 2000).index).toBe(-1);
  });
});
