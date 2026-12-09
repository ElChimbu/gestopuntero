// Grabador de muestras de gestos: guía al usuario por cada pose y guarda los 21 puntos de la mano
// que controla (coordenadas, nunca imagen) con la pose como etiqueta. Sirve para medir qué tan bien
// reconocen tus gestos las reglas actuales y, más adelante, para entrenar un clasificador.
// Como la práctica, no envía nada a Windows (el control queda en pausa mientras dura).

import { computeFeatures, type HandFeatures } from "../engine/features";
import type { Handedness, Vec3 } from "../engine/types";

export type PoseLabel =
  | "point"
  | "open"
  | "fist"
  | "pinch"
  | "middleTap"
  | "ringTap"
  | "pistol"
  | "trigger"
  | "v"
  | "call"
  | "claw"
  /** un gesto propio que graba el usuario (Mis gestos) */
  | "custom";

export interface PoseStep {
  id: PoseLabel;
  title: string;
  instruction: string;
}

export const POSES: readonly PoseStep[] = [
  { id: "point", title: "Apuntar", instruction: "Índice extendido, los otros dedos cerrados, como al mover el cursor." },
  { id: "open", title: "Palma abierta", instruction: "Mano abierta, todos los dedos estirados." },
  { id: "fist", title: "Puño", instruction: "Puño cerrado, como para hacer scroll." },
  { id: "pinch", title: "Pinza", instruction: "Juntá la punta del pulgar con la del índice y sostenela." },
  { id: "middleTap", title: "Pulgar y medio", instruction: "Juntá el pulgar con el medio (la postura del chasquido) y sostenela." },
  { id: "ringTap", title: "Pulgar y anular", instruction: "Juntá el pulgar con el anular (clic derecho) y sostenela." },
  { id: "pistol", title: "Pistola cargada", instruction: "Índice apuntando y pulgar levantado, como una pistola." },
  { id: "trigger", title: "Gatillo abajo", instruction: "Como la pistola, pero con el pulgar bajado contra el costado del índice." },
  { id: "v", title: "V", instruction: "Índice y medio extendidos en «V», anular y meñique cerrados." },
  { id: "call", title: "Llamame 🤙", instruction: "Pulgar y meñique estirados, los otros tres dedos cerrados (cambiar de ventana)." },
  { id: "claw", title: "Garra", instruction: "Dedos curvados a medias y separados del pulgar, como agarrando una perilla grande (volumen)." },
];

/** tiempo para acomodar la mano antes de grabar cada pose */
export const PREP_MS = 2000;
/** tiempo grabando cada pose (con la mano a la vista) */
export const REC_MS = 3500;
/** cuadros mínimos por pose; si no se juntan, se sigue esperando hasta `MAX_REC_MS` */
export const MIN_FRAMES = 20;
export const MAX_REC_MS = 10_000;

/** mano tal como la entrega MediaPipe (imagen sin espejar), solo coordenadas */
export interface RawHand {
  /** 21 × (x, y, z) normalizados a la imagen */
  lm: Float32Array;
  /** 21 × (x, y, z) en metros, si MediaPipe los dio */
  world: Float32Array | null;
  handedness: Handedness | null;
  aspect: number;
}

export interface Sample {
  label: PoseLabel;
  /** ms desde el inicio de la grabación */
  t: number;
  hand: Handedness | null;
  aspect: number;
  lm: number[];
  world: number[] | null;
}

export interface SampleSet {
  format: "gestopuntero.muestras";
  version: 1;
  createdAt: string;
  labels: PoseLabel[];
  /** ajustes con los que se grabó (para reproducir las medidas) */
  settings: { tipWeight: number; pinchClose: number; triggerClose: number };
  samples: Sample[];
}

export interface RecorderView {
  index: number;
  total: number;
  pose: PoseStep;
  phase: "prep" | "rec";
  /** avance de la fase (0..1) */
  progress: number;
  /** cuadros grabados de esta pose */
  frames: number;
  handVisible: boolean;
  done: boolean;
}

const round = (v: number) => Math.round(v * 1e5) / 1e5;

export class RecorderSession {
  private index = 0;
  private phase: "prep" | "rec" = "prep";
  private phaseStart: number;
  private recVisibleMs = 0;
  private lastT: number;
  private frames = 0;
  private handVisible = false;
  private readonly samples: Sample[] = [];
  done = false;

  constructor(
    private readonly start: number,
    private readonly poses: readonly PoseStep[] = POSES,
  ) {
    this.phaseStart = start;
    this.lastT = start;
  }

  /** Un cuadro: avanza las fases por tiempo y guarda la mano si se está grabando. */
  frame(raw: RawHand | null, t: number): void {
    if (this.done) return;
    const dt = Math.max(0, t - this.lastT);
    this.lastT = t;
    this.handVisible = raw !== null;
    if (this.phase === "prep") {
      if (t - this.phaseStart >= PREP_MS) {
        this.phase = "rec";
        this.phaseStart = t;
        this.recVisibleMs = 0;
        this.frames = 0;
      }
      return;
    }
    if (raw) {
      this.recVisibleMs += dt;
      this.frames++;
      this.samples.push({
        label: this.poses[this.index].id,
        t: Math.round(t - this.start),
        hand: raw.handedness,
        aspect: round(raw.aspect),
        lm: Array.from(raw.lm, round),
        world: raw.world ? Array.from(raw.world, round) : null,
      });
    }
    const enough = this.recVisibleMs >= REC_MS && this.frames >= MIN_FRAMES;
    if (enough || t - this.phaseStart >= MAX_REC_MS) this.next(t);
  }

  /** Saltear la pose actual (lo grabado queda). */
  skip(t: number): void {
    if (!this.done) this.next(t);
  }

  private next(t: number): void {
    this.index++;
    this.phase = "prep";
    this.phaseStart = t;
    this.frames = 0;
    if (this.index >= this.poses.length) this.done = true;
  }

  view(t: number): RecorderView {
    const i = Math.min(this.index, this.poses.length - 1);
    const progress =
      this.phase === "prep"
        ? Math.min(1, (t - this.phaseStart) / PREP_MS)
        : Math.min(1, Math.min(this.recVisibleMs / REC_MS, this.frames / MIN_FRAMES));
    return {
      index: i,
      total: this.poses.length,
      pose: this.poses[i],
      phase: this.phase,
      progress,
      frames: this.frames,
      handVisible: this.handVisible,
      done: this.done,
    };
  }

  get count(): number {
    return this.samples.length;
  }

  dataset(settings: SampleSet["settings"], now = new Date()): SampleSet {
    return {
      format: "gestopuntero.muestras",
      version: 1,
      createdAt: now.toISOString(),
      labels: this.poses.map((p) => p.id),
      settings,
      samples: this.samples,
    };
  }
}

// ── evaluación: ¿qué dicen las reglas actuales de cada muestra? ──

export type RuleLabel = PoseLabel | "other";

/**
 * Aproximación de cómo leen las reglas del motor una postura quieta (sin tiempos ni histéresis):
 * la misma prioridad que usa el motor (puño, pinzas, «llamame», «V», «L», apuntar, palma).
 */
export function ruleLabel(f: HandFeatures, th: { pinchClose: number; triggerClose: number }): RuleLabel {
  if (f.fist) return "fist";
  if (f.pinchRatio < th.pinchClose) return "pinch";
  if (f.middlePinchRatio < th.pinchClose) return "middleTap";
  if (f.ringPinchRatio < th.pinchClose && !f.vPose) return "ringTap";
  if (f.callPose) return "call";
  if (f.clawPose) return "claw";
  if (f.vPose) return "v";
  if (f.lPose) return "pistol";
  if (f.indexExtended && !f.middleExtended && !f.ringExtended && !f.pinkyExtended)
    return f.triggerRatio < th.triggerClose ? "trigger" : "point";
  if (f.open) return "open";
  return "other";
}

export interface PoseScore {
  label: PoseLabel;
  frames: number;
  /** fracción de cuadros que las reglas leen como esa pose */
  hit: number;
  /** con qué la confunden más seguido (null si no la confunden) */
  confused: RuleLabel | null;
  confusedShare: number;
}

export function toVec3(a: readonly number[]): Vec3[] {
  const out: Vec3[] = [];
  for (let i = 0; i + 2 < a.length; i += 3) out.push({ x: a[i], y: a[i + 1], z: a[i + 2] });
  return out;
}

/** Puntaje por pose: cuántos cuadros grabados reconocen las reglas con estos ajustes. */
export function evaluateSamples(set: SampleSet): PoseScore[] {
  const th = { pinchClose: set.settings.pinchClose, triggerClose: set.settings.triggerClose };
  const by = new Map<PoseLabel, Map<RuleLabel, number>>();
  for (const s of set.samples) {
    const f = computeFeatures(
      { landmarks: toVec3(s.lm), world: s.world ? toVec3(s.world) : null, aspect: s.aspect, handedness: s.hand },
      set.settings.tipWeight,
    );
    const got: RuleLabel = f ? ruleLabel(f, th) : "other";
    const m = by.get(s.label) ?? new Map<RuleLabel, number>();
    m.set(got, (m.get(got) ?? 0) + 1);
    by.set(s.label, m);
  }
  const out: PoseScore[] = [];
  for (const label of set.labels) {
    const m = by.get(label);
    if (!m) continue;
    let n = 0;
    for (const v of m.values()) n += v;
    let confused: RuleLabel | null = null;
    let worst = 0;
    for (const [k, v] of m) {
      if (k !== label && v > worst) {
        worst = v;
        confused = k;
      }
    }
    out.push({ label, frames: n, hit: (m.get(label) ?? 0) / n, confused, confusedShare: worst / n });
  }
  return out;
}

/** Nombre de archivo para guardar (sin caracteres raros). */
export function samplesFileName(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `muestras-${now.getFullYear()}${p(now.getMonth() + 1)}${p(now.getDate())}-${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}`;
}
