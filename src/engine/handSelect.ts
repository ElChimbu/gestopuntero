import type { Handedness, Vec2 } from "./types";

export type ControlHandPref = "auto" | Handedness;

export interface HandCandidate {
  handedness: Handedness | null;
  /** nudillo del índice en imagen espejada */
  anchor: Vec2;
}

/**
 * Elige qué mano mueve el cursor cuando la cámara ve dos.
 *  - Con una mano preferida, se usa esa; si MediaPipe duda de la etiqueta en una perspectiva
 *    rara, se mantiene la que venía controlando (continuidad de posición).
 *  - En automático se sigue a la mano que ya controlaba; si no hay ninguna, la derecha.
 */
export function chooseControlHand(hands: HandCandidate[], pref: ControlHandPref, last: Vec2 | null): number {
  if (!hands.length) return -1;
  const nearest = (maxDist: number) => {
    if (!last) return -1;
    let best = -1;
    let bestD = maxDist;
    hands.forEach((h, i) => {
      const d = Math.hypot(h.anchor.x - last.x, h.anchor.y - last.y);
      if (d < bestD) {
        bestD = d;
        best = i;
      }
    });
    return best;
  };

  if (pref !== "auto") {
    const byLabel = hands.findIndex((h) => h.handedness === pref);
    if (byLabel >= 0) return byLabel;
    return nearest(0.12);
  }
  const keep = nearest(0.25);
  if (keep >= 0) return keep;
  const right = hands.findIndex((h) => h.handedness === "Right");
  return right >= 0 ? right : 0;
}
