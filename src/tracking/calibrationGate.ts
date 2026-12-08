// Cambiar la calibración reinicia el filtro y el desfase del motor: en medio de una pinza el clic
// se vuelve arrastre (o el arrastre salta). El worker la pospone hasta que el cursor esté libre.

import type { CalibrationRect, EngineState } from "../engine/types";

/** ¿El cursor está ocupado (botón apretado, pinza, scroll o selector de ventanas en curso)? */
export function cursorBusy(state: EngineState, buttonDown: boolean): boolean {
  return (
    buttonDown ||
    state === "pinching" ||
    state === "dragging" ||
    state === "scrolling" ||
    state === "switching" ||
    state === "knob"
  );
}

export class DeferredCalibration {
  /** `rect: null` = volver al área por defecto (también es una calibración válida) */
  private pending: { rect: CalibrationRect | null } | null = null;

  constructor(private readonly apply: (rect: CalibrationRect | null) => void) {}

  get hasPending(): boolean {
    return this.pending !== null;
  }

  /** Llega una calibración: se aplica ya si el cursor está libre; si no, reemplaza a la pendiente. */
  offer(rect: CalibrationRect | null, busy: boolean): void {
    if (busy) {
      this.pending = { rect };
      return;
    }
    this.pending = null;
    this.apply(rect);
  }

  /** En cada cuadro (y al liberar): aplica la pendiente en cuanto el cursor queda libre. */
  flush(busy: boolean): void {
    if (busy || !this.pending) return;
    const { rect } = this.pending;
    this.pending = null;
    this.apply(rect);
  }

  /** Se descarta (por ejemplo, el worker se reinicia). */
  clear(): void {
    this.pending = null;
  }
}
