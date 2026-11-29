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
  /** solo cuentan las muestras de los últimos `windowMs` (README: «los últimos ~30 s de uso») */
  windowMs: number;
  /** muestras en movimiento necesarias dentro de la ventana */
  minSamples: number;
  /**
   * velocidad mínima entre muestras, en tamaños del área por segundo: la mano en reposo (apoyada
   * abajo, esperando) no cuenta como uso
   */
  minSpeed: number;
  /** en cada eje la mano tiene que haber recorrido al menos esta fracción del área */
  minSpread: number;
  /** fracción del ancho/alto del área que la mano tiene que salirse para contar */
  minOver: number;
  /** y fracción que tiene que sobrar del lado opuesto (si no, el área es chica, no está corrida) */
  minSpare: number;
  cooldownMs: number;
}

export const DEFAULT_DRIFT: DriftConfig = {
  sampleMs: 200,
  windowMs: 30_000,
  minSamples: 75,
  minSpeed: 0.12,
  minSpread: 0.4,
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
  private ts: number[] = [];
  private lastSample = -Infinity;
  /** posición de la muestra anterior (aunque no se haya guardado) para medir la velocidad */
  private prev: { x: number; y: number; t: number } | null = null;
  private cooldownUntil = -Infinity;

  constructor(cfg: Partial<DriftConfig> = {}) {
    this.cfg = { ...DEFAULT_DRIFT, ...cfg };
  }

  /** Calibración nueva, cámara nueva o ajuste recién hecho: se empieza de cero. */
  reset(t: number, cooldown = false): void {
    this.xs = [];
    this.ys = [];
    this.ts = [];
    this.prev = null;
    if (cooldown) this.cooldownUntil = t + this.cfg.cooldownMs;
  }

  /**
   * Un cuadro con la mano en uso (control activo y apuntando).
   * @param pointer punto de apuntado en la imagen espejada (el mismo espacio que la calibración)
   */
  feed(pointer: Vec2, rect: CalibrationRect, t: number): DriftShift | null {
    const cfg = this.cfg;
    if (t - this.lastSample < cfg.sampleMs) return null;
    this.lastSample = t;
    const w = rect.right - rect.left;
    const h = rect.bottom - rect.top;
    const prev = this.prev;
    // Sin referencia reciente (la mano se fue, otro gesto) no se sabe si se movía.
    const fresh = prev !== null && t - prev.t <= cfg.sampleMs * 3;
    const speed = fresh
      ? Math.hypot((pointer.x - prev.x) / w, (pointer.y - prev.y) / h) / ((t - prev.t) / 1000)
      : 0;
    if (prev) {
      prev.x = pointer.x;
      prev.y = pointer.y;
      prev.t = t;
    } else {
      this.prev = { x: pointer.x, y: pointer.y, t };
    }
    if (speed < cfg.minSpeed) return null; // mano quieta: no es uso

    this.xs.push(pointer.x);
    this.ys.push(pointer.y);
    this.ts.push(t);
    const from = t - cfg.windowMs;
    while (this.ts.length && this.ts[0] < from) {
      this.ts.shift();
      this.xs.shift();
      this.ys.shift();
    }
    if (this.xs.length < cfg.minSamples || t < this.cooldownUntil) return null;

    const sx = [...this.xs].sort((a, b) => a - b);
    const sy = [...this.ys].sort((a, b) => a - b);
    const xlo = quantile(sx, 0.05);
    const xhi = quantile(sx, 0.95);
    const ylo = quantile(sy, 0.05);
    const yhi = quantile(sy, 0.95);
    // Hace falta haber recorrido el área en los dos ejes: moverse poco en una zona no dice nada.
    if (xhi - xlo < cfg.minSpread * w || yhi - ylo < cfg.minSpread * h) return null;
    const dx = axisShift(xlo, xhi, rect.left, rect.right, cfg);
    const dy = axisShift(ylo, yhi, rect.top, rect.bottom, cfg);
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
