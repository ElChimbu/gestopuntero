import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS } from "../settings";
import { BASIC_PRACTICE, extraPracticeSteps, HAND_SEEN_MS, TutorialFlow } from "../tutorial";

describe("tutorial de uso inicial", () => {
  it("recorre bienvenida, cámara, calibración, lo básico, la pausa, los extras y el final", () => {
    const f = new TutorialFlow();
    const seen = [f.step];
    while (f.step !== "done") seen.push(f.next());
    expect(seen).toEqual(["welcome", "camera", "calibrate", "basics", "pause", "extras", "done"]);
    // en el final, «Siguiente» no pasa de largo
    expect(f.next()).toBe("done");
  });

  it("la cámara se cumple con la mano a la vista un segundo seguido", () => {
    const f = new TutorialFlow();
    f.next();
    f.frame(true, 0);
    f.frame(true, HAND_SEEN_MS / 2);
    expect(f.view().handProgress).toBe(0.5);
    f.frame(false, HAND_SEEN_MS * 0.6); // se cortó: vuelve a empezar
    expect(f.view().handProgress).toBe(0);
    f.frame(true, 2000);
    expect(f.ready()).toBe(false);
    f.frame(true, 2000 + HAND_SEEN_MS);
    expect(f.ready()).toBe(true);
    f.frame(false, 3100); // sacar la mano para tocar «Siguiente» no lo deshace
    expect(f.ready()).toBe(true);
  });

  it("calibrar y practicar se cumplen solo en su paso", () => {
    const f = new TutorialFlow();
    f.calibrationSaved(); // en la bienvenida no cuenta
    f.next();
    f.next();
    expect(f.step).toBe("calibrate");
    expect(f.ready()).toBe(false);
    f.calibrationSaved();
    expect(f.ready()).toBe(true);
    f.next();
    expect(f.ready()).toBe(false);
    f.practiceFinished();
    expect(f.ready()).toBe(true);
    // volver a la práctica la empieza de nuevo
    f.back();
    f.next();
    expect(f.ready()).toBe(false);
  });

  it("la «T» se queda en el tutorial: cumple el paso de la pausa y nunca reactiva el control", () => {
    const f = new TutorialFlow();
    expect(f.timeOutGesture()).toBe(true); // en la bienvenida tampoco reactiva
    for (let i = 0; i < 4; i++) f.next();
    expect(f.step).toBe("pause");
    expect(f.ready()).toBe(false);
    expect(f.timeOutGesture()).toBe(true);
    expect(f.ready()).toBe(true);
    // con la «T» apagada el paso solo explica el atajo
    const off = new TutorialFlow(false);
    for (let i = 0; i < 4; i++) off.next();
    expect(off.ready()).toBe(true);
  });

  it("elegir los extras agrega su práctica; quedarse con lo simple va al final", () => {
    const f = new TutorialFlow();
    for (let i = 0; i < 5; i++) f.next();
    expect(f.step).toBe("extras");
    f.chooseExtras(true);
    expect(f.step).toBe("extrasPractice");
    expect(f.view().total).toBe(8);
    f.practiceFinished();
    expect(f.next()).toBe("done");

    const g = new TutorialFlow();
    for (let i = 0; i < 5; i++) g.next();
    g.chooseExtras(false);
    expect(g.step).toBe("done");
    expect(g.view().total).toBe(7);
    // «Siguiente» sin elegir = quedarse con lo simple
    const h = new TutorialFlow();
    for (let i = 0; i < 6; i++) h.next();
    expect(h.step).toBe("done");
    expect(h.view().extras).toBe(false);
  });

  it("lo básico es lo del modo simple y los extras salen de lo que queda prendido", () => {
    expect(BASIC_PRACTICE).toEqual(["open", "pinchHold", "pinchClick", "fist"]);
    const st = { ...DEFAULT_SETTINGS, simpleMode: false };
    const ex = extraPracticeSteps(st);
    expect(ex).toContain("middle");
    expect(ex).toContain("right");
    expect(ex).not.toContain("swipe"); // deslizar viene apagado
    expect(extraPracticeSteps({ ...st, middleClick: false, rightClick: false, clap: false, frame: false, zoom: false, windowSwitch: false, volumeKnob: false })).toEqual([]);
  });
});
