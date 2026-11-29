import type { HandFeatures } from "./features";

/**
 * Deslizar con dos dedos: índice y medio extendidos («V» o juntos) y la mano se mueve rápido
 * hacia un costado. Mientras la pose se mantiene, el puntero queda quieto.
 *
 * Para no disparar el gesto contrario al volver la mano, después de un deslizamiento hay que
 * soltar la pose (cerrar o abrir la mano) o quedarse quieto un momento.
 */
export interface SwipeConfig {
  /** desplazamiento horizontal mínimo, en largos de palma */
  minPalms: number;
  /** en cuánto tiempo (ms) */
  windowMs: number;
  /** desvío vertical máximo relativo al horizontal */
  maxSlope: number;
  poseFrames: number;
  releaseFrames: number;
  /** quieto este tiempo después de deslizar: se puede volver a deslizar sin soltar la pose */
  rearmStillMs: number;
}

export const DEFAULT_SWIPE: SwipeConfig = {
  minPalms: 1.2,
  windowMs: 350,
  maxSlope: 0.6,
  poseFrames: 2,
  releaseFrames: 3,
  rearmStillMs: 400,
};

interface Sample {
  t: number;
  x: number;
  y: number;
}

export class SwipeDetector {
  private cfg: SwipeConfig;
  private poseCount = 0;
  private offCount = 0;
  private samples: Sample[] = [];
  private locked = false;
  private firedAt = -Infinity;
  /** la pose de deslizar está puesta: el puntero no se mueve */
  active = false;

  constructor(cfg: Partial<SwipeConfig> = {}) {
    this.cfg = { ...DEFAULT_SWIPE, ...cfg };
  }

  reset(): void {
    this.poseCount = 0;
    this.offCount = 0;
    this.samples = [];
    this.locked = false;
    this.active = false;
  }

  /** Devuelve la dirección cuando se completa un deslizamiento (en el sentido de la pantalla). */
  update(f: HandFeatures | null, t: number): "left" | "right" | null {
    const cfg = this.cfg;
    if (!f || !f.vPose) {
      this.poseCount = 0;
      this.offCount++;
      if (this.offCount >= cfg.releaseFrames || !f) {
        this.active = false;
        this.locked = false;
        this.samples = [];
      }
      return null;
    }
    this.offCount = 0;
    this.poseCount++;
    if (this.poseCount >= cfg.poseFrames) this.active = true;
    if (!this.active) return null;

    // En largos de palma: la misma velocidad sirve cerca o lejos de la cámara.
    const L = Math.max(f.palmLength, 1e-3);
    const cur: Sample = { t, x: (f.palmCenter.x * f.aspect) / L, y: f.palmCenter.y / L };
    this.samples.push(cur);
    while (this.samples.length && this.samples[0].t < t - Math.max(cfg.windowMs, cfg.rearmStillMs)) this.samples.shift();

    if (this.locked) {
      const recent = this.samples.filter((s) => s.t >= t - cfg.rearmStillMs);
      const span = recent.length ? Math.max(...recent.map((s) => Math.hypot(s.x - cur.x, s.y - cur.y))) : Infinity;
      if (t - this.firedAt >= cfg.rearmStillMs && recent[0] && t - recent[0].t >= cfg.rearmStillMs * 0.8 && span < 0.15) {
        this.locked = false;
        this.samples = [cur];
      }
      return null;
    }

    for (const s of this.samples) {
      if (s.t < t - cfg.windowMs) continue;
      const dx = cur.x - s.x;
      const dy = cur.y - s.y;
      if (Math.abs(dx) >= cfg.minPalms && Math.abs(dy) <= cfg.maxSlope * Math.abs(dx)) {
        this.locked = true;
        this.firedAt = t;
        this.samples = [cur];
        return dx > 0 ? "right" : "left";
      }
    }
    return null;
  }
}
