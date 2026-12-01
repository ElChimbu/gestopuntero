// Mini-cámara flotante: lo que se le manda a su ventana en cada cuadro. No lleva imagen ni los
// puntos de la mano: solo el área calibrada y el punto con el que se apunta (todo local).

import type { CalibrationRect, EngineState, Vec2 } from "../engine/types";

export type MiniCamMode = "off" | "search" | "point" | "press" | "scroll";

export interface MiniCamFrame {
  /** punto de apuntado en la imagen espejada (0..1); null si no hay mano */
  p: Vec2 | null;
  /** área calibrada, en la misma imagen */
  rect: CalibrationRect;
  /** ancho / alto de la imagen de la cámara */
  aspect: number;
  /** off = control en pausa; search = sin mano; press = botón apretado (clic o arrastre) */
  mode: MiniCamMode;
  /** el punto está fuera del área calibrada (el cursor queda pegado al borde) */
  out: boolean;
  /** manos a la vista */
  hands: number;
}

export interface MiniCamInput {
  /** el control mueve el mouse (activo y sin pausa por perfil de app) */
  active: boolean;
  state: EngineState;
  handVisible: boolean;
  pointer: Vec2 | null;
  rect: CalibrationRect;
  aspect: number | null;
  hands: number;
}

export function miniCamFrame(i: MiniCamInput): MiniCamFrame {
  const p = i.handVisible && i.pointer ? { x: i.pointer.x, y: i.pointer.y } : null;
  const r = i.rect;
  const out = p !== null && (p.x < r.left || p.x > r.right || p.y < r.top || p.y > r.bottom);
  let mode: MiniCamMode;
  if (!i.active) mode = "off";
  else if (!p) mode = "search";
  else if (i.state === "pinching" || i.state === "dragging") mode = "press";
  else if (i.state === "scrolling") mode = "scroll";
  else mode = "point";
  return {
    p,
    rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
    aspect: i.aspect && i.aspect > 0 ? i.aspect : 4 / 3,
    mode,
    out,
    hands: i.hands,
  };
}

/** movimiento mínimo del punto (en fracción de la imagen) que vale la pena redibujar */
const MOVE_EPS = 0.002;
/** aunque nada cambie, un cuadro cada tanto: la ventana sabe que la app sigue viva */
const KEEPALIVE_MS = 1000;

/**
 * Decide qué cuadros se mandan: cada mensaje cruza al proceso nativo y a otra ventana, así que se
 * omiten los que no cambian nada visible (mano quieta, sin mano, en pausa).
 */
export class MiniCamThrottle {
  private last: MiniCamFrame | null = null;
  private lastAt = -Infinity;

  shouldSend(f: MiniCamFrame, t: number): boolean {
    const l = this.last;
    const changed =
      !l ||
      l.mode !== f.mode ||
      l.out !== f.out ||
      l.hands !== f.hands ||
      l.aspect !== f.aspect ||
      l.rect.left !== f.rect.left ||
      l.rect.top !== f.rect.top ||
      l.rect.right !== f.rect.right ||
      l.rect.bottom !== f.rect.bottom ||
      (l.p === null) !== (f.p === null) ||
      (l.p !== null && f.p !== null && Math.hypot(l.p.x - f.p.x, l.p.y - f.p.y) > MOVE_EPS);
    if (!changed && t - this.lastAt < KEEPALIVE_MS) return false;
    this.last = f;
    this.lastAt = t;
    return true;
  }

  /** Al volver a mostrar la ventana: el próximo cuadro sale sí o sí. */
  reset(): void {
    this.last = null;
    this.lastAt = -Infinity;
  }
}
