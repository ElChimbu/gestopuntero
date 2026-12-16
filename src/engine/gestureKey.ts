// Llave de gestos (fase 2): una secuencia de posturas de mano que pide la app para reactivar el
// control. Acá está lo puro: qué postura de la lista es la mano y cómo se arma la secuencia cuadro a
// cuadro. La comparación con lo guardado (hash) está en `tracking/lock.ts`. No es seguridad fuerte:
// protege de que alguien reactive el control sin querer o sin saber la llave, no de un atacante.

import type { HandFeatures } from "./features";

/** Posturas que sirven para la llave: las que el motor distingue bien (sin pinzas, que se confunden). */
export const KEY_POSES = ["open", "fist", "point", "v", "l", "call"] as const;
export type KeyPose = (typeof KEY_POSES)[number];

export const KEY_POSE_LABEL: Record<KeyPose, string> = {
  open: "Palma abierta",
  fist: "Puño",
  point: "Apuntar (índice)",
  v: "V",
  l: "L",
  call: "Llamame 🤙",
};

export const KEY_POSE_ICON: Record<KeyPose, string> = {
  open: "✋",
  fist: "✊",
  point: "☝️",
  v: "✌️",
  l: "L",
  call: "🤙",
};

/** pulgar e índice casi juntos: es una pinza, no cuenta para la llave */
const PINCH_LIKE = 0.3;

/**
 * Qué postura de la llave es la mano (null si ninguna, o si está a medio camino). Misma prioridad
 * que el motor: puño, 🤙, V, L, apuntar, palma.
 */
export function keyPoseOf(f: HandFeatures): KeyPose | null {
  if (f.fist) return "fist";
  if (f.pinchRatio < PINCH_LIKE) return null;
  if (f.callPose) return "call";
  if (f.clawPose) return null;
  if (f.vPose) return "v";
  if (f.lPose) return "l";
  if (f.indexExtended && !f.middleExtended && !f.ringExtended && !f.pinkyExtended) return "point";
  if (f.open) return "open";
  return null;
}

/** cuánto se sostiene cada postura para que cuente */
export const KEY_HOLD_MS = 600;
/** entre una postura y la siguiente, la mano tiene que cambiar al menos esto (repetir = soltar y volver) */
export const KEY_CHANGE_MS = 250;
/** sin una postura nueva en este tiempo, lo ingresado se descarta */
export const KEY_STEP_TIMEOUT_MS = 6000;
export const KEY_MIN_LENGTH = 3;
export const KEY_MAX_LENGTH = 6;

export type KeyEvent =
  /** una postura más quedó ingresada */
  | { type: "step"; pose: KeyPose; entered: number }
  /** se completó la secuencia */
  | { type: "done"; sequence: KeyPose[] }
  /** pasó mucho sin una postura nueva: se empezó de nuevo */
  | { type: "timeout" };

/**
 * Arma la secuencia cuadro a cuadro: una postura cuenta al sostenerla KEY_HOLD_MS; para la
 * siguiente (aunque sea la misma) la mano tiene que cambiar al menos KEY_CHANGE_MS. Un cuadro raro
 * suelto no corta ni suma nada.
 */
export class KeySequencer {
  private seq: KeyPose[] = [];
  private cand: KeyPose | null = null;
  private candSince = 0;
  /** última postura ingresada: hasta que la mano cambie no vuelve a contar */
  private lastAccepted: KeyPose | null = null;
  private changeSince: number | null = null;
  private lastStepAt = 0;

  constructor(private length: number) {}

  get entered(): number {
    return this.seq.length;
  }

  get total(): number {
    return this.length;
  }

  /** postura que se está sosteniendo y cuánto falta (0..1), para la vista */
  holding(t: number): { pose: KeyPose; progress: number } | null {
    if (!this.cand || this.lastAccepted !== null) return null;
    return { pose: this.cand, progress: Math.min((t - this.candSince) / KEY_HOLD_MS, 1) };
  }

  reset(length = this.length) {
    this.length = length;
    this.seq = [];
    this.cand = null;
    this.lastAccepted = null;
    this.changeSince = null;
  }

  update(pose: KeyPose | null, t: number): KeyEvent | null {
    if (this.seq.length && t - this.lastStepAt > KEY_STEP_TIMEOUT_MS) {
      this.reset();
      return { type: "timeout" };
    }
    if (pose !== this.cand) {
      this.cand = pose;
      this.candSince = t;
    }
    // después de una postura, esperar a que la mano cambie (de verdad, no un cuadro suelto)
    if (this.lastAccepted !== null) {
      if (pose === this.lastAccepted) {
        this.changeSince = null;
        return null;
      }
      this.changeSince ??= t;
      if (t - this.changeSince < KEY_CHANGE_MS) return null;
      this.lastAccepted = null;
      this.changeSince = null;
      // la postura nueva se cuenta desde que empezó, no desde que se liberó la anterior
    }
    if (pose === null || t - this.candSince < KEY_HOLD_MS) return null;
    this.seq.push(pose);
    this.lastAccepted = pose;
    this.lastStepAt = t;
    if (this.seq.length >= this.length) {
      const sequence = this.seq;
      // la última postura sigue sostenida: no arranca la próxima secuencia hasta que la mano cambie
      this.seq = [];
      return { type: "done", sequence };
    }
    return { type: "step", pose, entered: this.seq.length };
  }
}
