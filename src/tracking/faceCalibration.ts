// Calibración de expresiones del modo cara (pura, con pruebas): grabás la cara neutra, un rato
// hablando y cada gesto, y los umbrales quedan entre lo que hace tu cara sin querer (neutra y
// hablando) y lo que hace cuando hacés el gesto. Así hablar o sonreír un poco no dispara nada.
// Solo usa números (expresiones de 0 a 1); como la práctica, no envía nada a Windows.

import type { FaceExpr } from "../engine/faceExpr";
import { DEFAULT_FACE_THRESHOLDS, type FaceThresholds } from "../engine/faceEngine";

export type FaceCalibStepId = "neutral" | "talk" | "smile" | "brows" | "jawOpen" | "pucker" | "eyes";

export interface FaceCalibStep {
  id: FaceCalibStepId;
  title: string;
  instruction: string;
  /** cuánto se graba (con la cara a la vista), después del tiempo para acomodarse */
  ms: number;
}

/** al empezar cada paso: tiempo para leer y hacer el gesto (no se graba) */
export const LEAD_MS = 1200;
/** si un gesto no se separa al menos esto de lo que hace tu cara sin querer, no sirve */
export const MIN_SPREAD = 0.15;

export const FACE_CALIB_STEPS: FaceCalibStep[] = [
  { id: "neutral", title: "Cara relajada", instruction: "Mirá la pantalla con la cara relajada, como cuando leés.", ms: 3000 },
  {
    id: "talk",
    title: "Hablando",
    instruction: "Hablá en voz alta como en una llamada: por ejemplo, decí los días de la semana.",
    ms: 5000,
  },
  { id: "smile", title: "Sonrisa (clic)", instruction: "Sonreí bien grande y sostené la sonrisa.", ms: 2000 },
  { id: "brows", title: "Cejas (clic derecho)", instruction: "Levantá las cejas bien arriba y sostenelas.", ms: 2000 },
  { id: "jawOpen", title: "Boca abierta (arrastrar)", instruction: "Abrí bien la boca y sostenela abierta.", ms: 2000 },
  { id: "pucker", title: "Beso (scroll)", instruction: "Fruncí los labios como para dar un beso y sostenelo.", ms: 2000 },
  {
    id: "eyes",
    title: "Ojos cerrados (pausa)",
    instruction: "Cerrá los dos ojos, contá hasta tres y abrilos.",
    ms: 3000,
  },
];

type Key = keyof FaceThresholds;
const KEYS: Key[] = ["smile", "brows", "jawOpen", "pucker", "eyes"];
const STEP_OF: Record<Key, FaceCalibStepId> = {
  smile: "smile",
  brows: "brows",
  jawOpen: "jawOpen",
  pucker: "pucker",
  eyes: "eyes",
};

function value(e: FaceExpr, k: Key): number {
  return k === "eyes" ? Math.min(e.blinkL, e.blinkR) : e[k];
}

function quantile(values: number[], q: number): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.round(q * (s.length - 1))))];
}

export interface FaceCalibResult {
  thresholds: FaceThresholds;
  /** gestos que no se separan bien de la cara sin querer: quedan con el umbral de fábrica */
  weak: Key[];
  /** por gesto: lo que hace tu cara sin querer (p95) y con el gesto (p75) */
  levels: Record<Key, { base: number; peak: number }>;
}

/**
 * Umbrales desde lo grabado: `on` a un 55 % del camino entre lo que hace tu cara sin querer y el
 * gesto, `off` a un 30 % (histéresis). Hablar entra en «sin querer»: abrir la boca al hablar no
 * llega al umbral del arrastre.
 */
export function thresholdsFrom(samples: Record<FaceCalibStepId, FaceExpr[]>): FaceCalibResult {
  const thresholds: FaceThresholds = { ...DEFAULT_FACE_THRESHOLDS };
  const weak: Key[] = [];
  const levels = {} as FaceCalibResult["levels"];
  const idle = [...samples.neutral, ...samples.talk];
  for (const k of KEYS) {
    const base = quantile(
      idle.map((e) => value(e, k)),
      0.95,
    );
    const own = samples[STEP_OF[k]].map((e) => value(e, k));
    // los ojos se cierran un rato del paso (no todo): un percentil más bajo
    const peak = quantile(own, k === "eyes" ? 0.6 : 0.75);
    levels[k] = { base: round2(base), peak: round2(peak) };
    if (!own.length || peak - base < MIN_SPREAD) {
      weak.push(k);
      continue;
    }
    const on = Math.min(base + 0.55 * (peak - base), 0.95);
    const off = Math.max(base + 0.3 * (peak - base), 0.05);
    thresholds[k] = { on: round2(on), off: round2(Math.min(off, on - 0.05)) };
  }
  return { thresholds, weak, levels };
}

export interface FaceCalibView {
  index: number;
  total: number;
  step: FaceCalibStep;
  /** grabando este paso (pasado el tiempo para acomodarse) */
  recording: boolean;
  progress: number;
  /** la cara no se ve: el paso espera */
  noFace: boolean;
  done: boolean;
  result: FaceCalibResult | null;
}

export class FaceCalibration {
  private index = 0;
  private stepStart: number | null = null;
  private recordedMs = 0;
  private lastT: number | null = null;
  private noFace = false;
  private readonly samples: Record<FaceCalibStepId, FaceExpr[]> = {
    neutral: [],
    talk: [],
    smile: [],
    brows: [],
    jawOpen: [],
    pucker: [],
    eyes: [],
  };
  private result: FaceCalibResult | null = null;

  get done(): boolean {
    return this.result !== null;
  }

  /** Un cuadro: la expresión leída (null sin cara). Devuelve el resultado al terminar el último paso. */
  frame(expr: FaceExpr | null, t: number): FaceCalibResult | null {
    if (this.result) return null;
    const dt = this.lastT === null ? 0 : Math.min(t - this.lastT, 200);
    this.lastT = t;
    this.noFace = !expr;
    if (!expr) return null;
    this.stepStart ??= t;
    if (t - this.stepStart < LEAD_MS) return null;
    const step = FACE_CALIB_STEPS[this.index];
    this.samples[step.id].push(expr);
    this.recordedMs += dt;
    if (this.recordedMs < step.ms) return null;
    return this.advance();
  }

  /** Saltea el paso actual (ese gesto queda con el umbral de fábrica). */
  skip(): FaceCalibResult | null {
    if (this.result) return null;
    this.samples[FACE_CALIB_STEPS[this.index].id] = [];
    return this.advance();
  }

  private advance(): FaceCalibResult | null {
    this.index++;
    this.stepStart = null;
    this.recordedMs = 0;
    if (this.index < FACE_CALIB_STEPS.length) return null;
    this.index = FACE_CALIB_STEPS.length - 1;
    this.result = thresholdsFrom(this.samples);
    return this.result;
  }

  view(t: number): FaceCalibView {
    const step = FACE_CALIB_STEPS[this.index];
    const recording = !this.result && this.stepStart !== null && t - this.stepStart >= LEAD_MS;
    return {
      index: this.index,
      total: FACE_CALIB_STEPS.length,
      step,
      recording,
      progress: this.result ? 1 : Math.round(Math.min(this.recordedMs / step.ms, 1) * 20) / 20,
      noFace: this.noFace,
      done: this.done,
      result: this.result,
    };
  }
}

function round2(v: number): number {
  return Math.round(v * 100) / 100;
}
