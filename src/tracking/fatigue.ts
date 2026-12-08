// Aviso de cansancio: con el brazo en el aire (modo normal), después de un rato largo de uso
// seguido sugiere el modo apoyado o pausar con la «T». Un descanso (sin la mano a la vista un
// minuto) vuelve a contar de cero. Puro, sin DOM.

/** uso seguido antes del primer aviso */
export const FATIGUE_MS = 10 * 60_000;
/** entre avisos */
export const FATIGUE_REPEAT_MS = 30 * 60_000;
/** sin la mano a la vista este tiempo cuenta como descanso */
export const REST_MS = 60_000;

export class FatigueMonitor {
  private activeMs = 0;
  private absentMs = 0;
  private lastT: number | null = null;
  private nextWarnAt = FATIGUE_MS;

  /** Un cuadro con el control activo; devuelve true cuando toca avisar. */
  update(handVisible: boolean, t: number): boolean {
    const dt = this.lastT === null ? 0 : Math.min(Math.max(t - this.lastT, 0), 1000);
    this.lastT = t;
    if (handVisible) {
      this.absentMs = 0;
      this.activeMs += dt;
    } else {
      this.absentMs += dt;
      if (this.absentMs >= REST_MS) this.reset();
    }
    if (this.activeMs >= this.nextWarnAt) {
      this.nextWarnAt = this.activeMs + FATIGUE_REPEAT_MS;
      return true;
    }
    return false;
  }

  /** Pausa, modo apoyado o descanso: se vuelve a contar desde cero. */
  reset(): void {
    this.activeMs = 0;
    this.absentMs = 0;
    this.nextWarnAt = FATIGUE_MS;
  }

  /** minutos de uso seguido (para el aviso) */
  get minutes(): number {
    return Math.round(this.activeMs / 60_000);
  }
}
