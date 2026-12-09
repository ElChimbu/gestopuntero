import { describe, expect, it } from "vitest";
import { computeFeatures, HandFeatures } from "../features";
import { framePoseStatus, TwoHandGestures } from "../twoHands";
import realHands from "./fixtures/real-hands.json";
import type { Action } from "../types";
import { synthHand, SynthOptions } from "./synthHand";

const FRAME_MS = 33;
const feat = (o: SynthOptions): HandFeatures => computeFeatures(synthHand(o), 0.2)!;

class Run {
  t = 1000;
  readonly g = new TwoHandGestures();
  readonly log: Action[] = [];
  snapAt = -Infinity;
  step(hands: SynthOptions[], n = 1) {
    for (let i = 0; i < n; i++) {
      this.t += FRAME_MS;
      this.log.push(...this.g.update(hands.map(feat), this.t, this.snapAt).actions);
    }
  }
}

const count = (a: Action[], type: Action["type"]) => a.filter((x) => x.type === type).length;

/** Dos manos abiertas que se acercan horizontalmente en `frames` frames. */
function approach(r: Run, frames: number, from = 0.25, to = 0.47) {
  for (let i = 0; i <= frames; i++) {
    const k = i / frames;
    const left = from + (to - from) * k;
    r.step([
      { x: left, y: 0.5, pose: "open", hand: "Left", roll: -70 },
      { x: 1 - left, y: 0.5, pose: "open", hand: "Right", roll: 70 },
    ]);
  }
}

describe("aplauso", () => {
  it("un aplauso emite una sola acción de multimedia", () => {
    const r = new Run();
    approach(r, 6);
    r.step([{ x: 0.5, y: 0.5, pose: "open" }], 5); // al chocar MediaPipe ve una sola mano
    expect(count(r.log, "mediaToggle")).toBe(1);
  });

  it("también se reconoce si al chocar una mano desaparece", () => {
    const r = new Run();
    approach(r, 5, 0.25, 0.42);
    r.step([], 4);
    expect(count(r.log, "mediaToggle")).toBe(1);
  });

  it("juntar las manos despacio no es un aplauso", () => {
    const r = new Run();
    approach(r, 60);
    expect(count(r.log, "mediaToggle")).toBe(0);
  });

  it("dos aplausos separados por una pausa emiten dos acciones; rebotes no", () => {
    const r = new Run();
    approach(r, 6);
    approach(r, 2, 0.47, 0.44); // rebote inmediato sin separar
    expect(count(r.log, "mediaToggle")).toBe(1);
    r.step([{ x: 0.25, y: 0.5, pose: "open" }, { x: 0.75, y: 0.5, pose: "open" }], 40);
    approach(r, 6);
    expect(count(r.log, "mediaToggle")).toBe(2);
  });

  it("con los puños cerrados no cuenta (no es un aplauso)", () => {
    const r = new Run();
    for (let i = 0; i <= 6; i++) {
      const left = 0.25 + (0.22 * i) / 6;
      r.step([
        { x: left, y: 0.5, pose: "fist" },
        { x: 1 - left, y: 0.5, pose: "fist" },
      ]);
    }
    expect(count(r.log, "mediaToggle")).toBe(0);
  });
});

describe("aplauso por sonido", () => {
  const twoUp: SynthOptions[] = [
    { x: 0.3, y: 0.5, pose: "open" },
    { x: 0.7, y: 0.5, pose: "open" },
  ];

  it("un golpe de sonido con las dos manos a la vista es un aplauso", () => {
    const r = new Run();
    r.step(twoUp, 10);
    r.step([], 2); // al chocar la cámara las pierde
    r.g.audioTransient(r.t);
    r.step([], 12);
    expect(count(r.log, "mediaToggle")).toBe(1);
  });

  it("sin manos levantadas un golpe (o la música) no hace nada", () => {
    const r = new Run();
    r.step([{ x: 0.5, y: 0.5 }], 30);
    r.g.audioTransient(r.t);
    r.step([{ x: 0.5, y: 0.5 }], 12);
    expect(count(r.log, "mediaToggle")).toBe(0);
  });

  it("el sonido de un chasquido no cuenta como aplauso", () => {
    const r = new Run();
    r.step(twoUp, 10);
    r.snapAt = r.t;
    r.g.audioTransient(r.t + 20);
    r.step(twoUp, 12);
    expect(count(r.log, "mediaToggle")).toBe(0);
  });

  it("con el micrófono desactivado los sonidos se ignoran", () => {
    const r = new Run();
    r.g.setConfig({ clapAudio: false });
    r.step(twoUp, 10);
    r.g.audioTransient(r.t);
    r.step(twoUp, 12);
    expect(count(r.log, "mediaToggle")).toBe(0);
  });
});

describe("marco con manos reales (foto de referencia)", () => {
  for (const [name, v] of Object.entries(realHands as Record<string, any>)) {
    if (v.landmarks.length < 2) continue;
    it(`${name}: las dos L se reconocen como marco`, () => {
      const f = v.landmarks.map((lm: any, i: number) =>
        computeFeatures({ landmarks: lm, world: v.world[i], aspect: v.w / v.h }, 0.2)!,
      );
      expect(f[0].lPose && f[1].lPose).toBe(true);
      expect(framePoseStatus(f[0], f[1])).toBe("ok");
      const g = new TwoHandGestures();
      let fired = 0;
      for (let t = 1000; t < 1600; t += 33) fired += g.update(f, t).actions.length;
      expect(fired).toBe(1);
    });
  }
});

describe("marco con las dos manos", () => {
  // Como en la foto: una L abajo a la izquierda (índice →, pulgar ↑) y otra arriba a la derecha
  // (índice ←, pulgar ↓). Coordenadas x de la imagen sin espejar.
  const bottomLeft: SynthOptions = { x: 0.72, y: 0.7, pose: "L", hand: "Left", roll: -90 };
  const topRight: SynthOptions = { x: 0.3, y: 0.3, pose: "L", hand: "Left", roll: 90 };

  it("sostener el marco emite una sola acción de pantalla completa", () => {
    const r = new Run();
    r.step([bottomLeft, topRight], 30);
    expect(count(r.log, "fullscreenToggle")).toBe(1);
  });

  it("mientras se arma el marco la mano que controla no mueve el cursor", () => {
    const g = new TwoHandGestures();
    const f = [feat(bottomLeft), feat(topRight)];
    expect(g.update(f, 1000).busy).toBe(true);
    expect(g.update([feat({ x: 0.5, y: 0.5 }), feat({ x: 0.2, y: 0.5, pose: "open" })], 2000).busy).toBe(false);
  });

  it("hay que sostenerlo: un instante no alcanza", () => {
    const r = new Run();
    r.step([bottomLeft, topRight], 5);
    r.step([{ ...bottomLeft, pose: "open" }, { ...topRight, pose: "open" }], 5);
    expect(count(r.log, "fullscreenToggle")).toBe(0);
  });

  it("deshacer y volver a hacer el marco alterna otra vez", () => {
    const r = new Run();
    r.step([bottomLeft, topRight], 20);
    r.step([{ ...bottomLeft, pose: "open" }, { ...topRight, pose: "open" }], 50);
    r.step([bottomLeft, topRight], 20);
    expect(count(r.log, "fullscreenToggle")).toBe(2);
  });

  it("con manos reales se deshace unos 400 ms entre un marco y otro: alcanza para volver a alternar", () => {
    const r = new Run();
    r.step([bottomLeft, topRight], 20);
    r.step([{ ...bottomLeft, pose: "open" }, { ...topRight, pose: "open" }], Math.round(400 / FRAME_MS));
    r.step([bottomLeft, topRight], Math.round(1500 / FRAME_MS)); // más que el enfriamiento
    expect(count(r.log, "fullscreenToggle")).toBe(2);
  });

  it("también vale el marco de «director» (índices verticales, pulgares horizontales)", () => {
    const r = new Run();
    // abajo a la izquierda: índice ↑ y pulgar →; arriba a la derecha: índice ↓ y pulgar ←
    r.step([{ x: 0.72, y: 0.7, pose: "L" }, { x: 0.3, y: 0.3, pose: "L", roll: 180 }], 30);
    expect(count(r.log, "fullscreenToggle")).toBe(1);
  });

  it("la L puede parpadear un cuadro sin cortar el gesto", () => {
    const r = new Run();
    for (let i = 0; i < 20; i++) {
      r.step(i % 4 === 3 ? [bottomLeft, { ...topRight, pose: "open" }] : [bottomLeft, topRight]);
    }
    expect(count(r.log, "fullscreenToggle")).toBe(1);
  });

  it("dos L que no forman un rectángulo no cuentan", () => {
    const r = new Run();
    // ambas con el índice hacia la derecha
    r.step([bottomLeft, { ...topRight, roll: -90 }], 30);
    // una sola L
    r.step([bottomLeft], 30);
    expect(count(r.log, "fullscreenToggle")).toBe(0);
  });
});
