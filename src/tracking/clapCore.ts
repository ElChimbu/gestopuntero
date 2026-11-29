/**
 * Núcleo del detector de aplausos (sin dependencias: se inyecta tal cual en el AudioWorklet).
 *
 * Un aplauso es un golpe de ruido de banda ancha que se apaga en pocas decenas de ms. Se pide:
 *  - subida brusca muy por encima del ruido de fondo,
 *  - cola corta (a los 20-50 ms la energía ya cayó),
 *  - contenido agudo (no un golpe sordo) y sin tono definido: descarta pitidos, notificaciones
 *    y voces, que son periódicos.
 */
export class ClapCore {
  bg = 0.002;
  prev = 0;
  refractory = 0;
  cand: { n: number; tail: number; peakRms: number; peak: number; tonal: number; hf: number } | null = null;
  readonly blockMs: number;

  constructor(readonly sampleRate: number) {
    this.blockMs = (128 * 1000) / sampleRate;
  }

  /** Procesa un bloque; devuelve el golpe confirmado (con su antigüedad en ms) o null. */
  push(ch: Float32Array): { peak: number; ageMs: number } | null {
    let e = 0;
    let peak = 0;
    for (let i = 0; i < ch.length; i++) {
      const v = ch[i];
      e += v * v;
      const a = v < 0 ? -v : v;
      if (a > peak) peak = a;
    }
    const rms = Math.sqrt(e / ch.length);
    let result: { peak: number; ageMs: number } | null = null;
    if (this.refractory > 0) this.refractory--;

    if (this.cand) {
      const c = this.cand;
      c.n++;
      if (c.n <= 3) {
        if (rms > c.peakRms) c.peakRms = rms;
        if (peak > c.peak) c.peak = peak;
        c.tonal = Math.max(c.tonal, ClapCore.tonality(ch));
        c.hf = Math.max(c.hf, ClapCore.hfRatio(ch));
      }
      if (c.n > 7) c.tail += rms;
      if (c.n >= 19) {
        const tail = c.tail / 12;
        if (tail < c.peakRms * 0.4 && c.tonal < 0.6 && c.hf > 0.08) {
          result = { peak: c.peak, ageMs: c.n * this.blockMs };
          this.refractory = Math.round(180 / this.blockMs);
        }
        this.cand = null;
      }
    } else if (this.refractory === 0 && rms > this.bg * 6 && rms > this.prev * 2.5 && peak > 0.06) {
      this.cand = { n: 0, tail: 0, peakRms: rms, peak, tonal: ClapCore.tonality(ch), hf: ClapCore.hfRatio(ch) };
    }
    if (!this.cand) this.bg = Math.max(0.0005, this.bg * 0.995 + rms * 0.005);
    this.prev = rms;
    return result;
  }

  /** Máxima autocorrelación normalizada (0 = ruido, ~1 = tono puro). */
  static tonality(x: Float32Array): number {
    let e0 = 0;
    for (let i = 0; i < x.length; i++) e0 += x[i] * x[i];
    if (e0 <= 1e-12) return 0;
    let best = 0;
    for (let lag = 4; lag <= 60; lag++) {
      let r = 0;
      let e1 = 0;
      for (let i = 0; i + lag < x.length; i++) {
        r += x[i] * x[i + lag];
        e1 += x[i + lag] * x[i + lag];
      }
      const n = r / Math.sqrt(e0 * e1 + 1e-12);
      if (n > best) best = n;
    }
    return best;
  }

  /** Energía de la primera diferencia / energía (≈2 para ruido blanco, ≈0 para graves). */
  static hfRatio(x: Float32Array): number {
    let e = 0;
    let d = 0;
    for (let i = 1; i < x.length; i++) {
      e += x[i] * x[i];
      const v = x[i] - x[i - 1];
      d += v * v;
    }
    return e > 1e-12 ? d / e : 0;
  }
}
