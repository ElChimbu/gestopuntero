import { describe, expect, it } from "vitest";
import { ClapCore } from "../clapCore";

const SR = 48000;

/** Genera audio por bloques de 128 muestras y cuenta los golpes detectados. */
function run(signal: (t: number, i: number) => number, seconds: number, seed = 1): number {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
  const core = new ClapCore(SR);
  let hits = 0;
  const block = new Float32Array(128);
  for (let b = 0; b < (seconds * SR) / 128; b++) {
    for (let k = 0; k < 128; k++) {
      const i = b * 128 + k;
      block[k] = signal(i / SR, i) + rnd() * 0.002; // ruido de fondo de la habitación
    }
    if (core.push(block)) hits++;
  }
  return hits;
}

const noise = (() => {
  let s = 7;
  return () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648) * 2 - 1;
})();

describe("detector de aplausos (micrófono)", () => {
  it("dos aplausos separados se detectan como dos golpes", () => {
    const clap = (t: number, at: number) => (t >= at ? noise() * 0.6 * Math.exp(-(t - at) / 0.008) : 0);
    expect(run((t) => clap(t, 0.5) + clap(t, 1.3), 2)).toBe(2);
  });

  it("un pitido o una notificación (tono) no es un aplauso", () => {
    const beep = (t: number) => (t > 0.5 && t < 0.65 ? Math.sin(2 * Math.PI * 1000 * t) * 0.5 : 0);
    const chime = (t: number) => (t > 1 ? Math.sin(2 * Math.PI * 2800 * t) * 0.5 * Math.exp(-(t - 1) / 0.03) : 0);
    expect(run((t) => beep(t) + chime(t), 2)).toBe(0);
  });

  it("la voz o un ruido sostenido no es un aplauso", () => {
    const sustained = (t: number) => (t > 0.5 && t < 0.9 ? noise() * 0.3 : 0);
    expect(run(sustained, 1.5)).toBe(0);
  });

  it("un golpe sordo y grave (mesa, puerta lejana) no es un aplauso", () => {
    const thump = (t: number) => (t > 0.5 ? Math.sin(2 * Math.PI * 70 * t) * 0.7 * Math.exp(-(t - 0.5) / 0.01) : 0);
    expect(run(thump, 1.5)).toBe(0);
  });
});
