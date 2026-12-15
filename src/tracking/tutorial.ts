// Tutorial de uso inicial: el recorrido paso a paso (política pura, con pruebas). El pipeline le
// avisa lo que pasa (mano a la vista, calibración guardada, práctica terminada, «T» reconocida) y
// la pantalla de bienvenida muestra la vista que publica. Como la práctica, no envía nada a Windows:
// mientras está abierto el control queda en pausa y la «T» no reactiva nada.

import type { StepId } from "./practice";
import type { Settings } from "./settings";

export type TutorialStepId =
  | "welcome"
  | "camera"
  | "calibrate"
  | "basics"
  | "pause"
  | "extras"
  | "extrasPractice"
  | "done";

/** Lo básico que se practica en el tutorial: lo mismo que deja el modo simple. */
export const BASIC_PRACTICE: StepId[] = ["open", "pinchHold", "pinchClick", "fist"];

/** cuánto tiempo seguido tiene que verse la mano para dar por buena la cámara */
export const HAND_SEEN_MS = 1000;

export interface TutorialView {
  step: TutorialStepId;
  /** posición del paso (desde 0) y cantidad de pasos del recorrido */
  index: number;
  total: number;
  /** el paso ya se cumplió: «Siguiente» se resalta */
  ready: boolean;
  /** cámara: cuánto de HAND_SEEN_MS lleva la mano a la vista (0..1) */
  handProgress: number;
  /** se guardó una calibración durante el tutorial */
  calibrated: boolean;
  /** pausa: se reconoció la «T» */
  timeOutSeen: boolean;
  /** gestos extra: null = todavía no eligió */
  extras: boolean | null;
}

/**
 * Gestos extra que se practican al final, según lo que queda prendido al salir del modo simple.
 * (La «T» ya se practicó en el paso de la pausa.)
 */
export function extraPracticeSteps(st: Settings): StepId[] {
  const out: StepId[] = [];
  if (st.middleClick) out.push("middle");
  if (st.rightClick) out.push("right");
  if (st.swipe) out.push("swipe");
  if (st.windowSwitch) out.push("window");
  if (st.volumeKnob) out.push("volume");
  if (st.clap) out.push("clap");
  if (st.frame) out.push("frame");
  if (st.zoom) out.push("zoom");
  return out;
}

export class TutorialFlow {
  private stepId: TutorialStepId = "welcome";
  private handSince: number | null = null;
  private handProgress = 0;
  private calibrated = false;
  private basicsDone = false;
  private extrasDone = false;
  private timeOutSeen = false;
  private extras: boolean | null = null;

  /** @param timeOut la «T» está prendida: si no, el paso de la pausa solo explica el atajo */
  constructor(private readonly timeOut = true) {}

  get step(): TutorialStepId {
    return this.stepId;
  }

  /** el recorrido según lo elegido: la práctica de extras solo si los pidió */
  private order(): TutorialStepId[] {
    const o: TutorialStepId[] = ["welcome", "camera", "calibrate", "basics", "pause", "extras"];
    if (this.extras) o.push("extrasPractice");
    o.push("done");
    return o;
  }

  /** el paso actual se cumplió (los que solo explican están siempre cumplidos) */
  ready(): boolean {
    switch (this.stepId) {
      case "camera":
        return this.handProgress >= 1;
      case "calibrate":
        return this.calibrated;
      case "basics":
        return this.basicsDone;
      case "pause":
        return this.timeOutSeen || !this.timeOut;
      case "extras":
        return this.extras !== null;
      case "extrasPractice":
        return this.extrasDone;
      default:
        return true;
    }
  }

  /** Avanza un paso (se puede avanzar sin cumplirlo: «Siguiente» siempre funciona). */
  next(): TutorialStepId {
    const o = this.order();
    const i = o.indexOf(this.stepId);
    // en «gestos extra» sin elegir, seguir es quedarse con lo simple
    if (this.stepId === "extras" && this.extras === null) this.extras = false;
    const after = this.order();
    if (i < o.length - 1) this.stepId = after[after.indexOf(this.stepId) + 1];
    this.enter();
    return this.stepId;
  }

  back(): TutorialStepId {
    const o = this.order();
    const i = o.indexOf(this.stepId);
    if (i > 0) this.stepId = o[i - 1];
    this.enter();
    return this.stepId;
  }

  private enter() {
    if (this.stepId === "camera") {
      this.handSince = null;
      this.handProgress = 0;
    }
    // la práctica vuelve a empezar al volver a entrar
    if (this.stepId === "basics") this.basicsDone = false;
    if (this.stepId === "extrasPractice") this.extrasDone = false;
  }

  /** Cada cuadro: en el paso de la cámara, cuánto lleva la mano a la vista sin cortarse. */
  frame(handVisible: boolean, t: number) {
    if (this.stepId !== "camera") return;
    if (!handVisible) {
      this.handSince = null;
      // si ya se cumplió no se pierde (la mano puede salir para tocar «Siguiente»)
      if (this.handProgress < 1) this.handProgress = 0;
      return;
    }
    this.handSince ??= t;
    this.handProgress = Math.max(this.handProgress, Math.min((t - this.handSince) / HAND_SEEN_MS, 1));
  }

  calibrationSaved() {
    if (this.stepId === "calibrate") this.calibrated = true;
  }

  practiceFinished() {
    if (this.stepId === "basics") this.basicsDone = true;
    if (this.stepId === "extrasPractice") this.extrasDone = true;
  }

  /** La «T» se reconoció. Devuelve si el tutorial se la queda (no pausa ni reactiva el control). */
  timeOutGesture(): boolean {
    if (this.stepId === "pause") this.timeOutSeen = true;
    return true;
  }

  /** En «gestos extra»: true = probarlos (sale del modo simple), false = quedarse con lo simple. */
  chooseExtras(want: boolean) {
    if (this.stepId !== "extras") return;
    this.extras = want;
    this.next();
  }

  view(): TutorialView {
    const o = this.order();
    return {
      step: this.stepId,
      index: o.indexOf(this.stepId),
      total: o.length,
      ready: this.ready(),
      handProgress: Math.round(this.handProgress * 10) / 10,
      calibrated: this.calibrated,
      timeOutSeen: this.timeOutSeen,
      extras: this.extras,
    };
  }
}
