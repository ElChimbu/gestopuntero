// Filtro One Euro (Casiez et al. 2012): suaviza el temblor a baja velocidad
// sin agregar retraso en movimientos rápidos.

function alpha(cutoffHz: number, dtSec: number): number {
  const tau = 1 / (2 * Math.PI * cutoffHz);
  return 1 / (1 + tau / dtSec);
}

export class OneEuro {
  private x: number | null = null;
  private dx = 0;
  private lastT = 0;

  constructor(
    public minCutoff: number,
    public beta: number,
    public dCutoff = 1.0,
  ) {}

  reset(): void {
    this.x = null;
    this.dx = 0;
  }

  filter(value: number, tMs: number): number {
    if (this.x === null) {
      this.x = value;
      this.lastT = tMs;
      return value;
    }
    const dt = Math.min(Math.max((tMs - this.lastT) / 1000, 1 / 240), 0.2);
    this.lastT = tMs;
    const rawDx = (value - this.x) / dt;
    this.dx = this.dx + alpha(this.dCutoff, dt) * (rawDx - this.dx);
    const cutoff = this.minCutoff + this.beta * Math.abs(this.dx);
    this.x = this.x + alpha(cutoff, dt) * (value - this.x);
    return this.x;
  }
}

export class OneEuro2D {
  private fx: OneEuro;
  private fy: OneEuro;

  constructor(minCutoff: number, beta: number) {
    this.fx = new OneEuro(minCutoff, beta);
    this.fy = new OneEuro(minCutoff, beta);
  }

  configure(minCutoff: number, beta: number): void {
    this.fx.minCutoff = this.fy.minCutoff = minCutoff;
    this.fx.beta = this.fy.beta = beta;
  }

  reset(): void {
    this.fx.reset();
    this.fy.reset();
  }

  filter(x: number, y: number, tMs: number): { x: number; y: number } {
    return { x: this.fx.filter(x, tMs), y: this.fy.filter(y, tMs) };
  }
}

/** Traduce el control "Suavizado" (0..1) a parámetros del filtro en unidades de pantalla. */
export function smoothingToFilter(smoothing: number): { minCutoff: number; beta: number } {
  const s = Math.min(Math.max(smoothing, 0), 1);
  // s=0 → 3 Hz (muy directo), s=0.5 → ~0.87 Hz, s=1 → 0.25 Hz (muy suave)
  const minCutoff = 0.25 * Math.pow(12, 1 - s);
  // beta alto = menos retraso al mover rápido; baja un poco con más suavizado
  const beta = 6 - 3 * s;
  return { minCutoff, beta };
}
