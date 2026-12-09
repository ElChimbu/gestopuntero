import { DwellClicker } from "./dwell";
import type { ScreenLayout, ScreenRect, Vec2 } from "./types";

/**
 * Lupa de precisión: con el cursor quieto un momento, se amplía la zona de alrededor (la lupa de
 * pantalla completa de Windows) y mientras tanto la mano mueve el cursor `level` veces más lento,
 * solo dentro de esa zona: el mismo recorrido de la mano cubre la zona ampliada, así un botón chico
 * se apunta con el pulso de uno grande. El punto bajo el cursor queda en el mismo lugar de la
 * pantalla al abrirla (la ampliación crece alrededor del cursor).
 *
 * Se cierra con un clic, con un movimiento rápido de la mano (querés ir a otro lado), al llevar
 * el cursor bastante más allá del borde, quieta `IDLE_MS` o con cualquier otro gesto. Después de
 * cerrarse no vuelve a abrirse hasta que el cursor se mueva (como la permanencia).
 */

/** cursor quieto este tiempo para abrir la lupa */
export const MAGNIFIER_MS = 800;
/** radio de quietud (en altos de pantalla) */
export const MAGNIFIER_RADIUS = 0.015;
/** la mano a esta velocidad (altos de pantalla por segundo) cierra la lupa: querés ir a otro lado */
export const EXIT_SPEED = 1.2;
/** pasarse del borde esta fracción del tamaño de la lupa la cierra */
const EXIT_MARGIN = 0.2;
/** abierta sin moverse este tiempo, se cierra sola */
export const IDLE_MS = 4000;

export interface MagnifierView extends ScreenRect {
  /** aumento (2 = el doble) */
  level: number;
}

function monitorOf(p: Vec2, layout: ScreenLayout): ScreenRect {
  for (const m of layout.monitors) {
    if (p.x >= m.x && p.x <= m.x + m.w && p.y >= m.y && p.y <= m.y + m.h) return m;
  }
  return layout.monitors[layout.primary] ?? layout.monitors[0] ?? { x: 0, y: 0, w: 1, h: 1 };
}

export class Magnifier {
  /** zona ampliada (coordenadas del escritorio virtual, 0..1); null = cerrada */
  view: MagnifierView | null = null;
  private readonly still: DwellClicker;
  private cursorAt: Vec2 = { x: 0, y: 0 };
  private handAt: Vec2 = { x: 0, y: 0 };
  private idle: { pos: Vec2; t: number } | null = null;

  constructor(private readonly dist: (a: Vec2, b: Vec2) => number) {
    this.still = new DwellClicker(dist);
  }

  get active(): boolean {
    return this.view !== null;
  }

  /** avance hacia abrirse (0..1) */
  get progress(): number {
    return this.view ? 0 : this.still.progress;
  }

  /**
   * Cuadro con el cursor libre y la lupa cerrada: cuenta la quietud y la abre centrada en el
   * cursor. `hand`: el punto de la mano (filtrado) en este cuadro.
   */
  watch(cursor: Vec2, hand: Vec2, t: number, layout: ScreenLayout, level: number): boolean {
    if (this.view) return false;
    if (!this.still.update(cursor, t, MAGNIFIER_MS, MAGNIFIER_RADIUS)) return false;
    const m = monitorOf(cursor, layout);
    const w = m.w / level;
    const h = m.h / level;
    // el punto bajo el cursor no se mueve: la zona se ubica en la misma proporción que el cursor
    this.view = { x: cursor.x - (cursor.x - m.x) / level, y: cursor.y - (cursor.y - m.y) / level, w, h, level };
    this.cursorAt = cursor;
    this.handAt = hand;
    this.idle = { pos: cursor, t };
    return true;
  }

  /**
   * Con la lupa abierta: dónde va el cursor para este punto de la mano. null = se cerró (la mano se
   * fue rápido, el cursor se pasó del borde o quedó quieta demasiado).
   */
  map(hand: Vec2, speed: number, t: number): Vec2 | null {
    const v = this.view;
    if (!v) return null;
    if (speed > EXIT_SPEED) return this.closeNull();
    const x = this.cursorAt.x + (hand.x - this.handAt.x) / v.level;
    const y = this.cursorAt.y + (hand.y - this.handAt.y) / v.level;
    const mx = v.w * EXIT_MARGIN;
    const my = v.h * EXIT_MARGIN;
    if (x < v.x - mx || x > v.x + v.w + mx || y < v.y - my || y > v.y + v.h + my) return this.closeNull();
    const p = { x: Math.min(Math.max(x, v.x), v.x + v.w), y: Math.min(Math.max(y, v.y), v.y + v.h) };
    if (!this.idle || this.dist(p, this.idle.pos) > MAGNIFIER_RADIUS / v.level) this.idle = { pos: p, t };
    else if (t - this.idle.t >= IDLE_MS) return this.closeNull();
    return p;
  }

  private closeNull(): null {
    this.close(this.idle?.pos ?? this.cursorAt);
    return null;
  }

  /** Cierra la lupa; no vuelve a abrirse hasta que el cursor se mueva desde `at`. */
  close(at: Vec2 | null): void {
    this.view = null;
    this.idle = null;
    if (at) this.still.disarm(at);
    else this.still.reset(null);
  }

  /** Cursor ocupado en otra cosa (otro gesto, botón apretado): no cuenta y queda desarmada. */
  hold(at: Vec2 | null): void {
    if (this.view) this.close(at);
    else this.still.reset(at);
  }
}
