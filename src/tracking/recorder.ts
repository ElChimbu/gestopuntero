// Grabador de muestras de gestos: guía al usuario por cada pose y guarda los 21 puntos de la mano
// que controla (coordenadas, nunca imagen) con la pose como etiqueta. Sirve para medir qué tan bien
// reconocen tus gestos las reglas actuales y, más adelante, para entrenar un clasificador.
// Como la práctica, no envía nada a Windows (el control queda en pausa mientras dura).

import { computeFeatures, type HandFeatures } from "../engine/features";
import type { Handedness, Vec3 } from "../engine/types";
import { VolumeKnob } from "../engine/volumeKnob";
import { TwoHandGestures } from "../engine/twoHands";
import { findTimeOut, TimeOutGesture } from "../engine/timeOut";
import { WindowSwitcher } from "../engine/switcher";
import { GestureEngine } from "../engine/gestureEngine";
import { rectFromCorners } from "../engine/features";
import { pinchThresholds } from "./workerConfig";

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
  /** movimientos: perilla de volumen (subir y bajar), aplauso, «T» de pausa y cambiar de ventana */
  | "knobUp"
  | "knobDown"
  | "clap"
  | "timeOut"
  | "windowSwitch"
  | "snap"
  | "frame"
  | "zoomIn"
  | "zoomOut"
  /** un gesto propio que graba el usuario (Mis gestos) */
  | "custom";

export interface PoseStep {
  id: PoseLabel;
  title: string;
  instruction: string;
  /**
   * movimiento, no postura: se graba más tiempo y se evalúa pasando la secuencia por el mismo
   * detector que usa el motor (no cuadro por cuadro)
   */
  motion?: boolean;
  /** se graban también las otras manos a la vista (el aplauso) */
  twoHands?: boolean;
}

export const POSES: readonly PoseStep[] = [
  { id: "point", title: "Apuntar", instruction: "Índice extendido, los otros dedos cerrados, como al mover el cursor." },
  { id: "open", title: "Palma abierta", instruction: "Mano abierta, todos los dedos estirados." },
  { id: "fist", title: "Puño", instruction: "Puño cerrado, como para hacer scroll." },
  { id: "pinch", title: "Pinza", instruction: "Juntá la punta del pulgar con la del índice y sostenela." },
  { id: "middleTap", title: "Pulgar y medio", instruction: "Juntá el pulgar con el medio (la postura del chasquido) y sostenela." },
  { id: "ringTap", title: "Pulgar y anular", instruction: "Juntá el pulgar con el anular (clic derecho) y sostenela." },
  { id: "v", title: "V", instruction: "Índice y medio extendidos en «V», anular y meñique cerrados." },
  { id: "call", title: "Llamame 🤙", instruction: "Pulgar y meñique estirados, los otros tres dedos cerrados (cambiar de ventana)." },
  { id: "claw", title: "Garra", instruction: "Dedos curvados a medias y separados del pulgar, como agarrando una perilla grande (volumen)." },
  {
    id: "knobUp",
    title: "Perilla: subir el volumen",
    instruction:
      "Hacé la garra quieta medio segundo y girá la mano en sentido horario, como subiendo una perilla. Abrí la mano, volvé y repetí.",
    motion: true,
  },
  {
    id: "knobDown",
    title: "Perilla: bajar el volumen",
    instruction: "Igual que subir, pero girando en sentido antihorario. Abrí la mano, volvé y repetí.",
    motion: true,
  },
  {
    id: "clap",
    title: "Aplauso",
    instruction: "Con las dos manos a la vista, aplaudí varias veces dejando un segundo entre aplauso y aplauso.",
    motion: true,
    twoHands: true,
  },
  {
    id: "timeOut",
    title: "Pausa («T»)",
    instruction:
      "La «T» de los árbitros: una mano plana y horizontal arriba y la otra vertical debajo, con los dedos tocando la palma de arriba. Sostenela un segundo, deshacela, esperá un segundo y repetí.",
    motion: true,
    twoHands: true,
  },
  {
    id: "windowSwitch",
    title: "Cambiar de ventana 🤙",
    instruction:
      "Hacé 🤙 (pulgar y meñique estirados) con la palma hacia la cámara, bajá el pulgar contra los dedos y levantalo dos veces, y abrí la mano. Repetí.",
    motion: true,
  },
  {
    id: "snap",
    title: "Chasquido",
    instruction: "Chasqueá los dedos (pulgar contra medio) frente a la cámara, con un segundo entre chasquido y chasquido.",
    motion: true,
  },
  {
    id: "frame",
    title: "Pantalla completa (marco)",
    instruction:
      "Formá un rectángulo con dos «L» en esquinas opuestas, como encuadrando una foto. Sostenelo medio segundo, deshacelo, esperá un segundo y repetí.",
    motion: true,
    twoHands: true,
  },
  {
    id: "zoomIn",
    title: "Zoom: acercar",
    instruction:
      "Cerrá los dos puños a la vez, esperá un instante y separalos. Abrí las manos, volvé y repetí.",
    motion: true,
    twoHands: true,
  },
  {
    id: "zoomOut",
    title: "Zoom: alejar",
    instruction:
      "Con las manos separadas, cerrá los dos puños a la vez, esperá un instante y juntalos. Abrí las manos, volvé y repetí.",
    motion: true,
    twoHands: true,
  },
];

/** los movimientos se graban más tiempo: varias repeticiones del gesto completo */
export const MOTION_MS = 8000;
export const MOTION_MIN_FRAMES = 50;
export const MOTION_MAX_MS = 20_000;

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
  /** en los movimientos de dos manos, 1 = la otra mano del mismo cuadro (sin el campo: la que controla) */
  i?: number;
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

function sampleOf(label: PoseLabel, t: number, raw: RawHand): Sample {
  return {
    label,
    t,
    hand: raw.handedness,
    aspect: round(raw.aspect),
    lm: Array.from(raw.lm, round),
    world: raw.world ? Array.from(raw.world, round) : null,
  };
}

/** tiempo grabando, cuadros mínimos y tope de cada paso */
function limits(p: PoseStep): [number, number, number] {
  return p.motion ? [MOTION_MS, MOTION_MIN_FRAMES, MOTION_MAX_MS] : [REC_MS, MIN_FRAMES, MAX_REC_MS];
}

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

  /**
   * Un cuadro: avanza las fases por tiempo y guarda la mano si se está grabando. `others`: las
   * demás manos a la vista (solo se guardan en los movimientos de dos manos).
   */
  frame(raw: RawHand | null, t: number, others: readonly RawHand[] | null = null): void {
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
    const pose = this.poses[this.index];
    if (raw) {
      this.recVisibleMs += dt;
      this.frames++;
      const rt = Math.round(t - this.start);
      this.samples.push(sampleOf(pose.id, rt, raw));
      if (pose.twoHands && others) {
        for (const o of others.slice(0, 1)) this.samples.push({ ...sampleOf(pose.id, rt, o), i: 1 });
      }
    }
    const [recMs, minFrames, maxMs] = limits(pose);
    const enough = this.recVisibleMs >= recMs && this.frames >= minFrames;
    if (enough || t - this.phaseStart >= maxMs) this.next(t);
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
        : Math.min(1, Math.min(this.recVisibleMs / limits(this.poses[i])[0], this.frames / limits(this.poses[i])[1]));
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
  if (f.middlePinchRatio < th.pinchClose && !f.thumbResting) return "middleTap";
  if (f.ringPinchRatio < th.pinchClose && !f.vPose && !f.thumbResting) return "ringTap";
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
  /** en los movimientos: qué hizo el detector con la secuencia (en lugar de la confusión) */
  detail?: string;
}

const MOTIONS = new Set<PoseLabel>(POSES.filter((p) => p.motion).map((p) => p.id));
/** repeticiones pedidas de un movimiento para considerarlo reconocido del todo (aplausos, «T», 🤙) */
export const CLAPS_EXPECTED = 3;
export const REPS_EXPECTED = CLAPS_EXPECTED;

/** cuadros de un movimiento de dos manos: todas las manos de cada momento, en orden */
function framesOf(own: readonly Sample[], tipWeight: number): [number, HandFeatures[]][] {
  const frames = new Map<number, HandFeatures[]>();
  for (const s of own) {
    const f = featuresOf(s, tipWeight);
    if (!f) continue;
    const list = frames.get(s.t) ?? [];
    list.push(f);
    frames.set(s.t, list);
  }
  return [...frames].sort((a, b) => a[0] - b[0]);
}

function featuresOf(s: Sample, tipWeight: number): HandFeatures | null {
  return computeFeatures(
    { landmarks: toVec3(s.lm), world: s.world ? toVec3(s.world) : null, aspect: s.aspect, handedness: s.hand },
    tipWeight,
  );
}

/**
 * Un movimiento grabado, pasado por el mismo detector que usa el motor:
 *  - perilla: los pasos de volumen hacia el lado pedido sobre todos los pasos (0 si no hubo ninguno);
 *  - aplauso: aplausos reconocidos sobre `CLAPS_EXPECTED` (solo con la vista, sin micrófono).
 * Los cuadros de cada paso están en orden y sin huecos grandes salvo cuando la mano no se vio.
 */
export function evaluateMotion(set: SampleSet, label: PoseLabel): PoseScore | null {
  const own = set.samples.filter((s) => s.label === label);
  if (!own.length) return null;
  const tw = set.settings.tipWeight;
  const pct = (k: number, n: number) => Math.round((100 * k) / Math.max(n, 1));
  if (label === "snap") {
    // el motor de una mano con solo el chasquido como clic (sin clic central ni derecho)
    const th = pinchThresholds(set.settings.pinchClose);
    const engine = new GestureEngine(
      {
        clickMode: "snap",
        middleClick: false,
        rightClick: false,
        tipWeight: tw,
        pinchCloseRatio: th.close,
        pinchOpenRatio: th.open,
        pinchApproachRatio: th.approach,
      },
      rectFromCorners({ x: 0.2, y: 0.2 }, { x: 0.8, y: 0.8 }),
    );
    engine.setEnabled(true);
    let snaps = 0;
    let touch = 0;
    let n = 0;
    for (const s of own) {
      if (s.i) continue;
      const f = featuresOf(s, tw);
      if (!f) continue;
      n++;
      if (f.middlePinchRatio < th.close && !f.thumbResting) touch++;
      const before = engine.lastSnapAt;
      engine.updateFeatures(f, s.t);
      if (engine.lastSnapAt !== before) snaps++;
    }
    return {
      label,
      frames: n,
      hit: Math.min(snaps / REPS_EXPECTED, 1),
      confused: null,
      confusedShare: 0,
      detail: `${snaps} ${snaps === 1 ? "chasquido reconocido" : "chasquidos reconocidos"} · pulgar y medio juntos en ${pct(touch, n)} % de los cuadros`,
    };
  }
  if (label === "frame" || label === "zoomIn" || label === "zoomOut") {
    const frames = framesOf(own, tw);
    const isFrame = label === "frame";
    const two = new TwoHandGestures({ clap: false, clapAudio: false, frame: isFrame, zoom: !isFrame });
    let frameEvents = 0;
    let zin = 0;
    let zout = 0;
    let shaped = 0;
    let both = 0;
    for (const [t, hands] of frames) {
      if (hands.length >= 2) both++;
      if (hands.length >= 2 && (isFrame ? hands[0].lPose && hands[1].lPose : hands[0].fist && hands[1].fist)) shaped++;
      const r = two.update(hands, t);
      if (r.events.includes("frame")) frameEvents++;
      for (const a of r.actions) {
        if (a.type !== "zoom") continue;
        if (a.steps > 0) zin += a.steps;
        else zout -= a.steps;
      }
    }
    const n = frames.length;
    if (isFrame) {
      return {
        label,
        frames: n,
        hit: Math.min(frameEvents / REPS_EXPECTED, 1),
        confused: null,
        confusedShare: 0,
        detail: `${frameEvents} ${frameEvents === 1 ? "marco reconocido" : "marcos reconocidos"} · dos «L» en ${pct(shaped, n)} % de los cuadros · las dos manos en ${pct(both, n)} %`,
      };
    }
    const right = label === "zoomIn" ? zin : zout;
    const total = zin + zout;
    return {
      label,
      frames: n,
      hit: total ? right / total : 0,
      confused: null,
      confusedShare: 0,
      detail: `${total ? `acercó ${zin} y alejó ${zout} pasos` : "no hubo zoom"} · dos puños en ${pct(shaped, n)} % de los cuadros · las dos manos en ${pct(both, n)} %`,
    };
  }
  if (label === "timeOut") {
    const frames = framesOf(own, tw);
    const gesture = new TimeOutGesture();
    let toggles = 0;
    let both = 0;
    let shaped = 0;
    for (const [t, hands] of frames) {
      if (hands.length >= 2) both++;
      if (findTimeOut(hands) >= 0) shaped++;
      if (gesture.update(hands, t).event === "toggle") toggles++;
    }
    return {
      label,
      frames: frames.length,
      hit: Math.min(toggles / REPS_EXPECTED, 1),
      confused: null,
      confusedShare: 0,
      detail: `${toggles} «T» reconocidas · forma de «T» en ${pct(shaped, frames.length)} % de los cuadros · las dos manos en ${pct(both, frames.length)} %`,
    };
  }
  if (label === "windowSwitch") {
    // solo la mano que controla (en la app, la otra mano apunta mientras tanto)
    const sw = new WindowSwitcher();
    let opens = 0;
    let steps = 0;
    let chosen = 0;
    let cancelled = 0;
    let call = 0;
    let n = 0;
    for (const s of own) {
      if (s.i) continue;
      const f = featuresOf(s, tw);
      if (!f) continue;
      n++;
      if (f.callPose) call++;
      for (const a of sw.update([f], s.t, () => true, true).actions) {
        if (a.type === "switcherOpen") opens++;
        else if (a.type === "switcherStep") steps++;
        else if (a.type === "switcherClose") {
          if (a.accept) chosen++;
          else cancelled++;
        }
      }
    }
    return {
      label,
      frames: n,
      // se abrió el selector y el pulgar pasó de ventana (2 pasos por repetición); elegir o
      // cancelar va en el detalle: hay quien pasa varias veces antes de abrir la mano
      hit: opens ? Math.min(steps / (2 * REPS_EXPECTED), 1) : 0,
      confused: null,
      confusedShare: 0,
      detail: `se abrió ${opens} ${opens === 1 ? "vez" : "veces"} · ${steps} ${steps === 1 ? "paso" : "pasos"} con el pulgar · eligió ${chosen}, canceló ${cancelled} · 🤙 en ${pct(call, n)} % de los cuadros`,
    };
  }
  if (label === "clap") {
    const two = new TwoHandGestures({ clap: true, clapAudio: false, frame: false, zoom: false });
    const frames = framesOf(own, tw);
    let claps = 0;
    let both = 0;
    for (const [t, hands] of frames) {
      if (hands.length >= 2) both++;
      claps += two.update(hands, t).events.filter((e) => e === "clap").length;
    }
    const n = frames.length;
    return {
      label,
      frames: n,
      hit: Math.min(claps / CLAPS_EXPECTED, 1),
      confused: null,
      confusedShare: 0,
      detail: `${claps} ${claps === 1 ? "aplauso reconocido" : "aplausos reconocidos"} · las dos manos en ${Math.round((100 * both) / Math.max(n, 1))} % de los cuadros`,
    };
  }
  const knob = new VolumeKnob();
  let up = 0;
  let down = 0;
  let claw = 0;
  let n = 0;
  for (const s of own) {
    if (s.i) continue;
    const f = featuresOf(s, tw);
    if (!f) continue;
    n++;
    if (f.clawPose) claw++;
    for (const a of knob.update(f, s.t)) {
      if (a.type !== "volume") continue;
      if (a.steps > 0) up += a.steps;
      else down -= a.steps;
    }
  }
  const right = label === "knobUp" ? up : down;
  const total = up + down;
  return {
    label,
    frames: n,
    hit: total ? right / total : 0,
    confused: null,
    confusedShare: 0,
    detail: total
      ? `subió ${up} y bajó ${down} pasos · garra en ${Math.round((100 * claw) / Math.max(n, 1))} % de los cuadros`
      : `no se movió el volumen · garra en ${Math.round((100 * claw) / Math.max(n, 1))} % de los cuadros`,
  };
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
    if (MOTIONS.has(s.label)) continue;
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
    if (MOTIONS.has(label)) {
      const ms = evaluateMotion(set, label);
      if (ms) out.push(ms);
      continue;
    }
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
