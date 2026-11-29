import type { Vec2 } from "./types";

/**
 * Clic por permanencia: si el cursor queda quieto (dentro de `radius`) durante `ms`, hace clic
 * ahí. Para quien no puede hacer la pinza ni el chasquido.
 *
 * Para no hacer clics sin querer, después de cada clic (y al aparecer la mano) el cursor tiene
 * que moverse un poco antes de que vuelva a contar.
 */
export class DwellClicker {
  private anchor: { pos: Vec2; t: number } | null = null;
  private armed = false;
  private lastClick: Vec2 | null = null;
  /** avance hacia el clic (0..1) */
  progress = 0;

  constructor(private readonly dist: (a: Vec2, b: Vec2) => number) {}

  /** Mano nueva o recuperada: no cuenta hasta que el cursor se mueva. */
  reset(at: Vec2 | null = null): void {
    this.anchor = null;
    this.armed = false;
    this.lastClick = at;
    this.progress = 0;
  }

  /**
   * Corta la cuenta sin desarmar. Ojo: si el cursor queda quieto después, vuelve a contar sin
   * moverse; para un gesto que congela el cursor (scroll, deslizar, dos manos) usá `reset`.
   */
  cancel(): void {
    this.anchor = null;
    this.progress = 0;
  }

  /** Hubo un clic por otro gesto: hay que moverse antes de que la permanencia vuelva a contar. */
  disarm(at: Vec2): void {
    this.reset(at);
  }

  /** Un cuadro con el cursor libre. Devuelve dónde hacer clic, o null. */
  update(cursor: Vec2, t: number, ms: number, radius: number): Vec2 | null {
    if (!this.armed) {
      this.progress = 0;
      if (!this.lastClick) this.lastClick = cursor;
      if (this.dist(cursor, this.lastClick) > radius * 2.5) {
        this.armed = true;
        this.anchor = { pos: cursor, t };
      }
      return null;
    }
    if (!this.anchor || this.dist(cursor, this.anchor.pos) > radius) {
      this.anchor = { pos: cursor, t };
      this.progress = 0;
      return null;
    }
    const held = t - this.anchor.t;
    this.progress = Math.min(held / ms, 1);
    if (held < ms) return null;
    const pos = this.anchor.pos;
    this.reset(pos);
    return pos;
  }
}
