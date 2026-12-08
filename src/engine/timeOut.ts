import type { GateVerdict } from "./faceId";
import type { HandFeatures } from "./features";
import type { Vec2 } from "./types";

/**
 * «Tiempo fuera» con las dos manos (la «T» de los árbitros): una mano plana y horizontal arriba y
 * la otra vertical debajo, con la punta de los dedos tocando la palma de la de arriba. Sostenida
 * T_HOLD_MS, pone o saca la pausa del control (como un interruptor). Para repetirla hay que
 * deshacer la «T».
 *
 * Con «solo el admin», mientras se sostiene la «T» se mira la cara: si no es el admin no pasa
 * nada (el que llama decide pedirla solo para reactivar; pausar lo puede hacer cualquiera).
 */

/** tiempo que hay que sostener la «T» */
export const T_HOLD_MS = 600;
/** cuadros perdidos tolerados mientras se sostiene (MediaPipe pierde manos superpuestas) */
export const T_GAP_MS = 200;
/** después de un cambio, la «T» no vuelve a contar por este tiempo */
export const T_COOLDOWN_MS = 1500;

const DEG = Math.PI / 180;
/** la mano de arriba: inclinada entre estos ángulos respecto de la vertical */
const HORIZ_MIN = 55 * DEG;
const HORIZ_MAX = 125 * DEG;
/** la mano de abajo: a lo sumo esto respecto de la vertical, con los dedos hacia arriba */
const VERT_MAX = 35 * DEG;
/** la punta del índice de abajo, a lo sumo a tantas palmas de la palma y los dedos de arriba */
const TOUCH_PALMS = 0.7;
/** la palma de abajo, al menos tantas palmas más abajo que la de arriba */
const BELOW_PALMS = 0.4;

function segDist(p: Vec2, a: Vec2, b: Vec2, aspect: number): number {
  const ab = { x: (b.x - a.x) * aspect, y: b.y - a.y };
  const ap = { x: (p.x - a.x) * aspect, y: p.y - a.y };
  const l2 = ab.x * ab.x + ab.y * ab.y;
  const k = l2 > 1e-12 ? Math.min(Math.max((ap.x * ab.x + ap.y * ab.y) / l2, 0), 1) : 0;
  return Math.hypot(ap.x - ab.x * k, ap.y - ab.y * k);
}

/** ¿`top` (horizontal) y `bottom` (vertical) forman la «T»? */
function isT(top: HandFeatures, bottom: HandFeatures): boolean {
  const rt = Math.abs(top.handRoll);
  if (rt < HORIZ_MIN || rt > HORIZ_MAX) return false;
  if (Math.abs(bottom.handRoll) > VERT_MAX) return false;
  if (!top.open || !bottom.open) return false;
  const palm = (top.palmLength + bottom.palmLength) / 2;
  if (bottom.palmCenter.y < top.palmCenter.y + BELOW_PALMS * palm) return false;
  const tip = { x: bottom.indexMcp.x + bottom.indexVec.x, y: bottom.indexMcp.y + bottom.indexVec.y };
  const topTip = { x: top.indexMcp.x + top.indexVec.x, y: top.indexMcp.y + top.indexVec.y };
  return segDist(tip, top.palmCenter, topTip, top.aspect) < TOUCH_PALMS * palm;
}

/** Busca la «T» entre las manos a la vista; devuelve el índice de la mano de arriba o -1. */
export function findTimeOut(hands: HandFeatures[]): number {
  for (let i = 0; i < hands.length; i++) {
    for (let j = 0; j < hands.length; j++) {
      if (i !== j && isT(hands[i], hands[j])) return i;
    }
  }
  return -1;
}

export type TimeOutEvent = "toggle" | "denied" | null;

export interface TimeOutResult {
  /** avance de la «T» sostenida (0..1) */
  progress: number;
  event: TimeOutEvent;
  /** hay una «T» en curso: el puntero no tiene que moverse ni hacer clic */
  holding: boolean;
}

export type TimeOutGate = (at: Vec2, progress: number, claimId: number, t: number) => GateVerdict;

export class TimeOutGesture {
  private since: number | null = null;
  private lastSeen = -Infinity;
  private needRelease = false;
  private cooldownUntil = -Infinity;
  private claimId = 0;

  update(hands: HandFeatures[], t: number, gate?: TimeOutGate): TimeOutResult {
    const top = findTimeOut(hands);
    if (top < 0) {
      if (t - this.lastSeen > T_GAP_MS) {
        this.since = null;
        this.needRelease = false;
      }
      const progress = this.since === null ? 0 : Math.min((t - this.since) / T_HOLD_MS, 1);
      return { progress, event: null, holding: this.since !== null };
    }
    this.lastSeen = t;
    if (this.needRelease || t < this.cooldownUntil) return { progress: 0, event: null, holding: true };
    if (this.since === null) {
      this.since = t;
      this.claimId++;
    }
    const progress = Math.min((t - this.since) / T_HOLD_MS, 1);
    if (gate) {
      const v = gate(hands[top].palmCenter, progress, this.claimId, t);
      if (v === "no") {
        this.done(t);
        return { progress: 0, event: "denied", holding: true };
      }
      if (progress < 1 || v === "pending") return { progress, event: null, holding: true };
    } else if (progress < 1) {
      return { progress, event: null, holding: true };
    }
    this.done(t);
    return { progress: 1, event: "toggle", holding: true };
  }

  reset(): void {
    this.since = null;
    this.needRelease = false;
    this.lastSeen = -Infinity;
  }

  private done(t: number) {
    this.since = null;
    this.needRelease = true;
    this.cooldownUntil = t + T_COOLDOWN_MS;
  }
}
