import type { ControlHandPref } from "./handSelect";
import type { Handedness, Vec2 } from "./types";

/**
 * Mano fija: con varias personas frente a la cámara, solo controla la mano que se reclamó.
 *
 *  - «waiting»: nadie tiene el control. Una mano abierta y quieta durante `CLAIM_MS` lo toma
 *    (si hay varias abiertas, la más grande: suele ser la de quien está más cerca).
 *  - «locked»: se sigue a esa mano por continuidad de posición y tamaño; las demás se ignoran.
 *    Si no aparece durante `LOST_MS`, se suelta y hay que volver a reclamar.
 *
 * Es puro y O(manos) por cuadro (MediaPipe entrega como mucho dos).
 */

export type HandLockState = "waiting" | "locked";

export interface LockCandidate {
  handedness: Handedness | null;
  /** nudillo del índice en imagen espejada */
  anchor: Vec2;
  /** largo de la palma en la imagen (distingue una mano cercana de una lejana) */
  size: number;
  /** mano abierta (al menos tres dedos extendidos) */
  open: boolean;
}

export interface HandLockResult {
  /** índice de la mano que controla, -1 = ninguna */
  index: number;
  state: HandLockState;
  /** avance del reclamo (0..1) mientras se espera */
  progress: number;
  /** hay manos a la vista que no son la fija */
  intruder: boolean;
  /** cambio de estado en este cuadro («denied»: el portero rechazó el reclamo) */
  event: "claimed" | "lost" | "denied" | null;
}

/**
 * Portero opcional del reclamo (reconocimiento del admin). Se consulta en cada cuadro del reclamo
 * con la mano candidata; `claimId` cambia cada vez que el reclamo vuelve a empezar.
 */
export type ClaimGate = (index: number, progress: number, claimId: number, t: number) => "ok" | "no" | "pending";

/** después de un rechazo, nadie puede reclamar durante este tiempo */
export const DENY_MS = 1500;

/** tiempo con la palma abierta y quieta para tomar el control */
export const CLAIM_MS = 1000;
/** cuánto se puede mover el nudillo durante el reclamo (fracción de la imagen) */
export const CLAIM_STILL = 0.05;
/** sin ver la mano fija este tiempo, se suelta */
export const LOST_MS = 3000;
/** salto máximo entre cuadros para seguir siendo la misma mano */
export const FOLLOW_DIST = 0.25;
/** después de perderla un momento, puede volver un poco más lejos */
export const RETURN_DIST = 0.4;
/** tolerancia de tamaño (una mano 1,6 veces más grande o más chica es de otra persona) */
export const SIZE_TOL = 1.6;

const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.y - b.y);

export class HandLock {
  state: HandLockState = "waiting";
  private claimAt: number | null = null;
  private claimFrom: Vec2 | null = null;
  private claimLast: Vec2 | null = null;
  private pos: Vec2 | null = null;
  private size = 0;
  private lastSeen = -Infinity;
  private claimId = 0;
  private deniedUntil = -Infinity;

  reset(): void {
    this.state = "waiting";
    this.clearClaim();
    this.pos = null;
    this.size = 0;
    this.lastSeen = -Infinity;
    this.deniedUntil = -Infinity;
  }

  update(hands: readonly LockCandidate[], pref: ControlHandPref, t: number, gate?: ClaimGate): HandLockResult {
    return this.state === "locked" ? this.follow(hands, t) : this.claim(hands, pref, t, gate);
  }

  private clearClaim(): void {
    this.claimAt = null;
    this.claimFrom = null;
    this.claimLast = null;
  }

  private claim(hands: readonly LockCandidate[], pref: ControlHandPref, t: number, gate?: ClaimGate): HandLockResult {
    if (t < this.deniedUntil) {
      this.clearClaim();
      return { index: -1, state: "waiting", progress: 0, intruder: hands.length > 0, event: null };
    }
    // la que se venía midiendo (si sigue abierta y cerca) o la abierta más grande
    let pick = -1;
    let best = Infinity;
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      if (!h.open || (pref !== "auto" && h.handedness !== pref)) continue;
      const score = this.claimLast ? dist(h.anchor, this.claimLast) : -h.size;
      if (this.claimLast && score > FOLLOW_DIST) continue;
      if (score < best) {
        best = score;
        pick = i;
      }
    }
    if (pick < 0 && this.claimLast) {
      // la que se medía se cerró o se fue: probar de nuevo con cualquiera
      this.clearClaim();
      return this.claim(hands, pref, t, gate);
    }
    if (pick < 0) {
      this.clearClaim();
      return { index: -1, state: "waiting", progress: 0, intruder: hands.length > 0, event: null };
    }

    const h = hands[pick];
    if (this.claimAt === null || !this.claimFrom || dist(h.anchor, this.claimFrom) > CLAIM_STILL) {
      this.claimAt = t;
      this.claimFrom = h.anchor;
      this.claimId++;
    }
    this.claimLast = h.anchor;
    const progress = Math.min(1, (t - this.claimAt) / CLAIM_MS);
    const verdict = gate ? gate(pick, progress, this.claimId, t) : "ok";
    if (verdict === "no") {
      this.clearClaim();
      this.deniedUntil = t + DENY_MS;
      return { index: -1, state: "waiting", progress: 0, intruder: hands.length > 0, event: "denied" };
    }
    if (progress < 1 || verdict === "pending")
      return { index: -1, state: "waiting", progress, intruder: hands.length > 1, event: null };

    this.state = "locked";
    this.clearClaim();
    this.pos = h.anchor;
    this.size = h.size;
    this.lastSeen = t;
    return { index: pick, state: "locked", progress: 1, intruder: hands.length > 1, event: "claimed" };
  }

  private follow(hands: readonly LockCandidate[], t: number): HandLockResult {
    const reach = t - this.lastSeen > 300 ? RETURN_DIST : FOLLOW_DIST;
    let pick = -1;
    let best = reach;
    for (let i = 0; i < hands.length; i++) {
      const h = hands[i];
      const ratio = h.size / Math.max(this.size, 1e-6);
      if (ratio > SIZE_TOL || ratio < 1 / SIZE_TOL) continue;
      const d = this.pos ? dist(h.anchor, this.pos) : 0;
      if (d < best) {
        best = d;
        pick = i;
      }
    }
    if (pick >= 0) {
      const h = hands[pick];
      this.pos = h.anchor;
      this.size += (h.size - this.size) * 0.2;
      this.lastSeen = t;
      return { index: pick, state: "locked", progress: 1, intruder: hands.length > 1, event: null };
    }
    if (t - this.lastSeen > LOST_MS) {
      this.reset();
      return { index: -1, state: "waiting", progress: 0, intruder: hands.length > 0, event: "lost" };
    }
    return { index: -1, state: "locked", progress: 1, intruder: hands.length > 0, event: null };
  }
}
