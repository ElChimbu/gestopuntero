import type { HandFeatures } from "./features";
import type { Action } from "./types";

/**
 * Volumen con una perilla imaginaria:
 *  - desbloqueo: la «garra» (dedos curvados a medias, pulgar enfrentado) quieta `ARM_MS`;
 *  - girar la mano en sentido horario sube y antihorario baja, un paso cada `STEP_DEG`;
 *  - abrir la mano suelta la perilla. Volver a agarrar antes de `REGRIP_MS` sigue sin esperar
 *    (trinquete, como una perilla real, para recorrer más de lo que gira la muñeca);
 *  - girada más de `REPEAT_DEG`, sigue sola de a un paso cada `REPEAT_MS` (como mantener la tecla).
 * Cada paso es relativo: no queda nada apretado, así que perder la mano no deja estados trabados.
 */

/** garra quieta este tiempo para desbloquear */
export const ARM_MS = 500;
/** cuánto puede correrse la palma mientras se desbloquea (en largos de palma) */
const ARM_STILL = 0.25;
/** después de soltar, volver a agarrar dentro de este tiempo no pide desbloquear de nuevo */
export const REGRIP_MS = 1500;
/** grados de giro por paso de volumen */
export const STEP_DEG = 10;
/** histéresis en fracción de paso: el primer paso pide 8°, volver atrás otros 6° */
const STEP_HYST = 0.8;
/** pasos como mucho por cuadro (un salto del seguimiento no lleva el volumen al tope) */
const MAX_STEPS_PER_FRAME = 3;
/** girada más que esto, repite sola */
export const REPEAT_DEG = 60;
export const REPEAT_MS = 200;
/** agarrada sin girar este tiempo: se suelta sola */
export const IDLE_MS = 4000;
/** cuadros sin la garra para soltar (un cuadro raro no suelta) */
const EXIT_FRAMES = 2;

const DEG = 180 / Math.PI;

export type KnobPhase = "idle" | "arming" | "active";

export class VolumeKnob {
  phase: KnobPhase = "idle";
  /** avance del desbloqueo (0..1) */
  progress = 0;
  private armStart = 0;
  private anchor = { x: 0, y: 0 };
  private exit = 0;
  private zero = 0;
  private index = 0;
  private lastMoveT = 0;
  private repeatT: number | null = null;
  private releasedAt = -Infinity;
  /** después de soltarse sola, la garra tiene que soltarse antes de volver a desbloquear */
  private needRelease = false;
  private hist: number[] = [];

  get active(): boolean {
    return this.phase === "active";
  }

  private angle(f: HandFeatures): number {
    // mediana de 3: un cuadro con la mano en una perspectiva rara no mueve el volumen
    this.hist.push(f.handRoll * DEG);
    if (this.hist.length > 3) this.hist.shift();
    const s = [...this.hist].sort((a, b) => a - b);
    return s[s.length >> 1];
  }

  update(f: HandFeatures, t: number): Action[] {
    const a = this.angle(f);

    if (this.phase === "idle") {
      if (!f.clawPose) {
        this.needRelease = false;
        return [];
      }
      if (this.needRelease) return [];
      if (t - this.releasedAt <= REGRIP_MS) {
        this.activate(a, t);
        return [];
      }
      this.phase = "arming";
      this.armStart = t;
      this.anchor = { ...f.palmCenter };
      this.exit = 0;
      this.progress = 0;
      return [];
    }

    if (this.phase === "arming") {
      if (!f.clawPose) {
        if (++this.exit >= EXIT_FRAMES) this.reset();
        return [];
      }
      this.exit = 0;
      const moved = Math.hypot((f.palmCenter.x - this.anchor.x) * f.aspect, f.palmCenter.y - this.anchor.y);
      if (moved > ARM_STILL * Math.max(f.palmLength, 1e-3)) {
        this.armStart = t;
        this.anchor = { ...f.palmCenter };
      }
      this.progress = Math.min((t - this.armStart) / ARM_MS, 1);
      if (this.progress >= 1) this.activate(a, t);
      return [];
    }

    // activa
    if (!f.clawPose) {
      if (++this.exit >= EXIT_FRAMES) {
        this.reset();
        this.releasedAt = t;
      }
      return [];
    }
    this.exit = 0;

    const rel = a - this.zero;
    const p = rel / STEP_DEG;
    let steps = 0;
    while (p - this.index > STEP_HYST && Math.abs(steps) < MAX_STEPS_PER_FRAME) {
      this.index++;
      steps++;
    }
    while (this.index - p > STEP_HYST && Math.abs(steps) < MAX_STEPS_PER_FRAME) {
      this.index--;
      steps--;
    }

    if (Math.abs(rel) > REPEAT_DEG) {
      if (this.repeatT === null) this.repeatT = t;
      else if (t - this.repeatT >= REPEAT_MS) {
        this.repeatT = t;
        steps += Math.sign(rel);
      }
    } else {
      this.repeatT = null;
    }

    if (steps !== 0) {
      this.lastMoveT = t;
      return [{ type: "volume", steps }];
    }
    if (t - this.lastMoveT > IDLE_MS) {
      this.reset();
      this.needRelease = true;
    }
    return [];
  }

  /** Suelta la perilla (mano perdida, pausa, otro gesto). Sin pasos pendientes: nada que deshacer. */
  cancel(): void {
    this.reset();
    this.releasedAt = -Infinity;
    this.needRelease = false;
    this.hist = [];
  }

  private activate(a: number, t: number): void {
    this.phase = "active";
    this.progress = 1;
    this.zero = a;
    this.index = 0;
    this.exit = 0;
    this.repeatT = null;
    this.lastMoveT = t;
  }

  private reset(): void {
    this.phase = "idle";
    this.progress = 0;
    this.exit = 0;
    this.repeatT = null;
  }
}
