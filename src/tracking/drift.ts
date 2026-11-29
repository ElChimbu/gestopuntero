// Recalibración automática: si la cámara se movió, la mano empieza a salirse del área calibrada
// por un lado (el cursor queda pegado a ese borde) y deja de llegar al otro. Se detecta mirando
// dónde estuvo la mano en los últimos ~30 s de uso y se corre el área para que la vuelva a
// contener, sin cambiar su tamaño.

import type { CalibrationRect, Vec2 } from "../engine/types";

export interface DriftShift {
  /** área corrida */
  rect: CalibrationRect;
  dx: number;
  dy: number;
  /** explicación corta para el usuario */
  reason: string;
}

export interface DriftConfig {
  sampleMs: number;
  windowSamples: number;
  minSamples: number;
  /** fracción del ancho/alto del área que la mano tiene que salirse para contar */
  minOver: number;
  /** y fracción que tiene que sobrar del lado opuesto (si no, el área es chica, no está corrida) */
  minSpare: number;
  cooldownMs: number;
}

export const DEFAULT_DRIFT: DriftConfig = {
  sampleMs: 200,
  windowSamples: 150,
  minSamples: 120,
  minOver: 0.08,
  minSpare: 0.12,
  cooldownMs: 60_000,
};

function quantile(sorted: number[], q: number): number {
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))];
}

/** Cuánto correr un eje: negativo = hacia el inicio. 0 si no hace falta. */
function axisShift(lo: number, hi: number, start: number, end: number, cfg: DriftConfig): number {
  const size = end - start;
  const overStart = start - lo; // la mano pasa del borde inicial
  const overEnd = hi - end;
  const spareStart = lo - start; // margen sin usar
  const spareEnd = end - hi;
  const margin = 0.03 * size;
  if (overStart > cfg.minOver * size && spareEnd > cfg.minSpare * size) return -Math.min(overStart + margin, spareEnd);
  if (overEnd > cfg.minOver * size && spareStart > cfg.minSpare * size) return Math.min(overEnd + margin, spareStart);
  return 0;
}

export class DriftMonitor {
  private cfg: DriftConfig;
  private xs: number[] = [];
  private ys: number[] = [];
  private lastSample = -Infinity;
  private cooldownUntil = -Infinity;

  constructor(cfg: Partial<DriftConfig> = {}) {
    this.cfg = { ...DEFAULT_DRIFT, ...cfg };
  }

  /** Calibración nueva, cámara nueva o ajuste recién hecho: se empieza de cero. */
  reset(t: number, cooldown = false): void {
    this.xs = [];
    this.ys = [];
    if (cooldown) this.cooldownUntil = t + this.cfg.cooldownMs;
  }

  /**
   * Un cuadro con la mano en uso (control activo, apuntando o arrastrando).
   * @param pointer punto de apuntado en la imagen espejada (el mismo espacio que la calibración)
   */
  feed(pointer: Vec2, rect: CalibrationRect, t: number): DriftShift | null {
    const cfg = this.cfg;
    if (t - this.lastSample < cfg.sampleMs) return null;
    this.lastSample = t;
    this.xs.push(pointer.x);
    this.ys.push(pointer.y);
    if (this.xs.length > cfg.windowSamples) {
      this.xs.shift();
      this.ys.shift();
    }
    if (this.xs.length < cfg.minSamples || t < this.cooldownUntil) return null;

    const sx = [...this.xs].sort((a, b) => a - b);
    const sy = [...this.ys].sort((a, b) => a - b);
    const dx = axisShift(quantile(sx, 0.05), quantile(sx, 0.95), rect.left, rect.right, cfg);
    const dy = axisShift(quantile(sy, 0.05), quantile(sy, 0.95), rect.top, rect.bottom, cfg);
    if (dx === 0 && dy === 0) return null;

    // Sin salir de la imagen.
    const cdx = Math.min(Math.max(dx, -rect.left), 1 - rect.right);
    const cdy = Math.min(Math.max(dy, -rect.top), 1 - rect.bottom);
    if (Math.abs(cdx) < 0.005 && Math.abs(cdy) < 0.005) return null;
    this.reset(t, true);
    const parts: string[] = [];
    if (cdx) parts.push(cdx < 0 ? "a la izquierda" : "a la derecha");
    if (cdy) parts.push(cdy < 0 ? "hacia arriba" : "hacia abajo");
    return {
      rect: { left: rect.left + cdx, right: rect.right + cdx, top: rect.top + cdy, bottom: rect.bottom + cdy },
      dx: cdx,
      dy: cdy,
      reason: `tu mano se salía del área calibrada ${parts.join(" y ")}`,
    };
  }
}
