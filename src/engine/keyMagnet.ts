import type { KeyMagnet, ScreenRect, Vec2 } from "./types";

/**
 * Imán del teclado en pantalla: dentro del área del teclado el cursor se muestra en el centro de
 * la tecla más cercana. Con histéresis: para pasar a la vecina hay que entrar bien en ella (la
 * tecla actual se agranda `HYST` de su tamaño por cada lado), así el temblor no cambia de tecla.
 * El clic se hace donde se ve el cursor, o sea en el centro de la tecla.
 */

/** cuánto se agranda la tecla actual (fracción de su ancho/alto, por lado) */
export const HYST = 0.2;

const inside = (p: Vec2, r: ScreenRect, grow = 0) =>
  p.x >= r.x - r.w * grow && p.x <= r.x + r.w * (1 + grow) && p.y >= r.y - r.h * grow && p.y <= r.y + r.h * (1 + grow);

const center = (r: ScreenRect): Vec2 => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/**
 * Arma el imán a partir de dónde está la ventana del teclado (escritorio virtual) y dónde están
 * sus teclas (fracciones de la ventana). Sin teclas o sin ventana, no hay imán.
 */
export function magnetFromWindow(win: ScreenRect | null, keys: ScreenRect[]): KeyMagnet | null {
  if (!win || !keys.length) return null;
  return {
    area: win,
    keys: keys.map((k) => ({ x: win.x + k.x * win.w, y: win.y + k.y * win.h, w: k.w * win.w, h: k.h * win.h })),
  };
}

export class KeySnap {
  /** tecla enganchada, o −1 */
  key = -1;
  private source: KeyMagnet | null = null;

  /** Devuelve dónde mostrar el cursor para la posición `p` de la mano. O(teclas), sin allocations grandes. */
  apply(p: Vec2, m: KeyMagnet | null, aspect: number): Vec2 {
    if (m !== this.source) {
      this.source = m;
      this.key = -1;
    }
    if (!m || !m.keys.length || !inside(p, m.area)) {
      this.key = -1;
      return p;
    }
    const keys = m.keys;
    if (this.key >= 0 && this.key < keys.length && inside(p, keys[this.key], HYST)) return center(keys[this.key]);

    let best = -1;
    let bestD = Infinity;
    for (let i = 0; i < keys.length; i++) {
      const r = keys[i];
      if (inside(p, r)) {
        best = i;
        break;
      }
      // entre teclas: la de centro más cercano (en píxeles, corrigiendo el aspecto del escritorio)
      const c = center(r);
      const d = Math.hypot((p.x - c.x) * aspect, p.y - c.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    }
    this.key = best;
    return center(keys[best]);
  }

  reset(): void {
    this.key = -1;
  }
}
