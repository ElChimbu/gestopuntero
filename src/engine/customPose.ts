import type { Handedness, Vec3 } from "./types";

/**
 * Gestos propios: posturas de la mano que el usuario graba (unos segundos) y asocia a un atajo de
 * teclado. Se reconocen comparando con las muestras grabadas (vecino más cercano), sin entrenar
 * nada: el «descriptor» es la forma de la mano en el marco de la palma, así no importa dónde está
 * la mano, a qué distancia ni cuánto está girada; y la izquierda se espeja para valer con las dos.
 *
 * La forma que estima MediaPipe cambia con el ángulo (los dedos tapados o de punta a la cámara
 * los adivina), así que la grabación es por zonas, como registrar una huella: de frente, girada a
 * cada lado, inclinada, rotada y más lejos. El umbral sale de cuánto difieren las zonas entre sí
 * (lo que hay que tolerar para reconocer un ángulo intermedio), con tope por las posturas de uso
 * normal grabadas («negativos»); y cada coordenada pesa según cuánto varía con el ángulo.
 *
 * Para que no salte mientras se usa la mano normalmente, la postura tiene que sostenerse quieta
 * HOLD_MS, y una postura que las reglas leen como un gesto del motor (apuntar, pinza, puño…) solo
 * cuenta si en la grabación las reglas también la leyeron así.
 */

/** puntos que entran al descriptor (todos menos la muñeca, que es el origen) */
const N = 20;
export const DESCRIPTOR_LEN = N * 3;
/** muestras que se guardan por gesto con una sola zona (gestos de antes de las zonas) */
export const MAX_TEMPLATE_FRAMES = 30;
/** muestras por zona que se guardan */
export const FRAMES_PER_ZONE = 8;
/** zonas guiadas (0 = de frente); las de número mayor son «perspectivas agregadas» a mano */
export const GUIDED_ZONES = 6;
/** perspectivas agregadas que se guardan como mucho (las más nuevas) */
export const MAX_EXTRA_ZONES = 2;
/** tiempo que hay que sostener la postura */
export const HOLD_MS = 600;
/** cuadros perdidos tolerados mientras se sostiene */
export const GAP_MS = 200;
/** después de disparar, la misma postura no vuelve a contar hasta soltarla; y nada cuenta por este tiempo */
export const COOLDOWN_MS = 1200;
/** la palma tiene que estar casi quieta (palmas por segundo) */
export const STILL_PALMS_PER_S = 0.9;
/** umbral de parecido: piso, techo y cuántas veces la dispersión de lo grabado */
// piso medido con manos reales: entre sesiones distintas (luz, distancia, otra mano) la misma postura
// queda a 0,4–0,7; con 0,6 la reconoce ~80 % de los cuadros y otras posturas caen dentro ~1 %
const THR_MIN = 0.6;
/** el uso normal grabado puede bajar el umbral hasta acá (más estricto que el piso) */
const THR_NEG_MIN = 0.35;
const THR_MAX = 1.2;
const THR_SPREAD = 2.5;
/** fracción de la distancia entre zonas que se tolera (un ángulo intermedio queda a mitad de camino) */
const THR_CROSS = 0.6;
/** los negativos tienen que quedar a esta fracción del umbral o más lejos */
const NEG_MARGIN = 0.8;
/** pesos por coordenada: piso de la varianza y límites */
const W_FLOOR = 0.05 * 0.05;
const W_MIN = 0.3;
const W_MAX = 3;
/** una lectura de las reglas que aparece en esta fracción de lo grabado cuenta como conflicto */
const CONFLICT_SHARE = 0.15;

/**
 * Postura grabada. `conflicts`: gestos del motor con los que la leyeron las reglas al grabarla (solo
 * con esas lecturas, o «otra»/«abierta», se compara). `views`: zona de cada muestra; `weights`: peso
 * de cada coordenada (sin pesos, todas pesan 1).
 */
export interface PoseTemplate {
  frames: number[][];
  threshold: number;
  conflicts: string[];
  views?: number[];
  weights?: number[];
}

/** Una muestra grabada: descriptor, zona y cómo la leyeron las reglas. */
export interface PoseSample {
  d: ArrayLike<number>;
  zone: number;
  label: string;
}

/** Postura de uso normal (no es ningún gesto propio). */
export interface NegativeSample {
  d: ArrayLike<number>;
  label: string;
}

export interface Hotkey {
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  win: boolean;
  /** tecla virtual de Windows */
  vk: number;
}

export interface CustomGesture {
  id: string;
  name: string;
  hotkey: Hotkey;
  template: PoseTemplate;
  enabled: boolean;
}

const sub = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const norm = (a: Vec3): Vec3 => {
  const l = Math.hypot(a.x, a.y, a.z) || 1;
  return { x: a.x / l, y: a.y / l, z: a.z / l };
};
const cross = (a: Vec3, b: Vec3): Vec3 => ({ x: a.y * b.z - a.z * b.y, y: a.z * b.x - a.x * b.z, z: a.x * b.y - a.y * b.x });

/**
 * Forma de la mano en el marco de la palma: origen en la muñeca, «y» hacia el nudillo del medio,
 * «x» de índice a meñique, escala = largo de la palma. Usa los puntos 3D en metros si están (más
 * estables); si no, los de imagen con el aspecto corregido. Null si la mano es degenerada.
 */
export function poseDescriptor(
  landmarks: readonly Vec3[],
  world: readonly Vec3[] | null | undefined,
  aspect: number,
  hand: Handedness | null | undefined,
): Float32Array | null {
  const src: Vec3[] =
    world && world.length >= 21 ? (world as Vec3[]) : landmarks.map((p) => ({ x: p.x * aspect, y: p.y, z: p.z * aspect }));
  if (src.length < 21) return null;
  const o = src[0];
  const yv = sub(src[9], o);
  const scale = Math.hypot(yv.x, yv.y, yv.z);
  if (scale < 1e-6) return null;
  const y = norm(yv);
  const xr = sub(src[17], src[5]);
  const x = norm(sub(xr, { x: y.x * dot(xr, y), y: y.y * dot(xr, y), z: y.z * dot(xr, y) }));
  const z = cross(x, y);
  // la izquierda es el espejo de la derecha: «x» e «y» salen de la propia mano, así que el espejo
  // solo invierte «z» (el frente de la palma); se da vuelta para comparar la forma, no el lado
  const sz = hand === "Left" ? -1 : 1;
  const out = new Float32Array(DESCRIPTOR_LEN);
  for (let i = 1; i <= N; i++) {
    const d = sub(src[i], o);
    out[(i - 1) * 3] = dot(d, x) / scale;
    out[(i - 1) * 3 + 1] = dot(d, y) / scale;
    out[(i - 1) * 3 + 2] = (sz * dot(d, z)) / scale;
  }
  return out;
}

export function descriptorDistance(a: ArrayLike<number>, b: ArrayLike<number>, w?: ArrayLike<number>): number {
  let s = 0;
  if (w) {
    for (let i = 0; i < DESCRIPTOR_LEN; i++) {
      const d = a[i] - b[i];
      s += w[i] * d * d;
    }
  } else {
    for (let i = 0; i < DESCRIPTOR_LEN; i++) {
      const d = a[i] - b[i];
      s += d * d;
    }
  }
  return Math.sqrt(s);
}

/** Distancia al vecino más cercano de la plantilla (con sus pesos). */
export function templateDistance(t: PoseTemplate, d: ArrayLike<number>): number {
  let best = Infinity;
  for (const f of t.frames) {
    const v = descriptorDistance(f, d, t.weights);
    if (v < best) best = v;
  }
  return best;
}

/** Hacia dónde mira la mano: giro y cabeceo de la palma, rotación en la imagen (grados) y tamaño. */
export interface HandView {
  yaw: number;
  pitch: number;
  roll: number;
  /** largo de la palma en la imagen (alto de imagen) */
  size: number;
}

const DEG = 180 / Math.PI;

export function handView(landmarks: readonly Vec3[], world: readonly Vec3[] | null | undefined, aspect: number): HandView | null {
  if (landmarks.length < 21) return null;
  const src: readonly Vec3[] =
    world && world.length >= 21 ? world : landmarks.map((p) => ({ x: p.x * aspect, y: p.y, z: p.z * aspect }));
  const n = cross(sub(src[5], src[0]), sub(src[17], src[0]));
  const nl = Math.hypot(n.x, n.y, n.z);
  if (nl < 1e-9) return null;
  const dx = (landmarks[9].x - landmarks[0].x) * aspect;
  const dy = landmarks[9].y - landmarks[0].y;
  return {
    yaw: Math.atan2(n.x, n.z) * DEG,
    pitch: Math.asin(Math.max(-1, Math.min(1, n.y / nl))) * DEG,
    roll: Math.atan2(dx, -dy) * DEG,
    size: Math.hypot(dx, dy),
  };
}

/** diferencia de ángulos en (−180, 180] */
export function angleDiff(a: number, b: number): number {
  let d = (a - b) % 360;
  if (d > 180) d -= 360;
  if (d <= -180) d += 360;
  return d;
}

const median = (v: number[]): number => {
  if (!v.length) return 0;
  const a = [...v].sort((x, y) => x - y);
  return a[Math.floor(a.length / 2)];
};

/** k muestras repartidas a lo largo de la lista */
function spreadPick<T>(v: readonly T[], k: number): T[] {
  if (v.length <= k) return [...v];
  return Array.from({ length: k }, (_, i) => v[Math.floor((i * v.length) / k)]);
}

export interface BuildOptions {
  /** muestras mínimas (en total) */
  minFrames?: number;
  /** posturas de uso normal: el umbral no las alcanza */
  negatives?: readonly NegativeSample[];
  /** conflictos que ya tenía la plantilla (al mejorar un gesto) */
  keepConflicts?: readonly string[];
}

export interface BuildResult {
  template: PoseTemplate;
  /** el umbral quedó en el piso por posturas de uso normal muy parecidas */
  nearNegatives: boolean;
  /** zonas distintas en la plantilla */
  zones: number;
}

const wantsGate = (label: string, conflicts: readonly string[]) =>
  label === "other" || label === "open" || conflicts.includes(label);

/**
 * Arma la plantilla con lo grabado. Por zona se guardan hasta FRAMES_PER_ZONE muestras repartidas
 * (sin zonas, como antes, hasta MAX_TEMPLATE_FRAMES). El umbral es el mayor entre «la dispersión de
 * lo grabado» y «una fracción de la distancia entre zonas», con tope por los negativos.
 */
export function buildTemplate(samples: readonly PoseSample[], opts: BuildOptions = {}): BuildResult | null {
  if (samples.length < (opts.minFrames ?? 10)) return null;

  // muestras por zona (las perspectivas agregadas: solo las más nuevas)
  const byZone = new Map<number, PoseSample[]>();
  for (const x of samples) {
    const list = byZone.get(x.zone);
    if (list) list.push(x);
    else byZone.set(x.zone, [x]);
  }
  const extras = [...byZone.keys()].filter((z) => z >= GUIDED_ZONES).sort((a, b) => b - a);
  for (const z of extras.slice(MAX_EXTRA_ZONES)) byZone.delete(z);
  const zones = [...byZone.keys()].sort((a, b) => a - b);
  const perZone = zones.length === 1 ? MAX_TEMPLATE_FRAMES : FRAMES_PER_ZONE;
  const kept: PoseSample[] = [];
  for (const z of zones) kept.push(...spreadPick(byZone.get(z)!, perZone));
  const frames = kept.map((x) => Array.from(x.d, (v) => Math.round(v * 1000) / 1000));
  const views = kept.map((x) => x.zone);

  // pesos: con varias zonas, las coordenadas que cambian mucho con el ángulo pesan menos
  let weights: number[] | undefined;
  if (zones.length >= 3) {
    const mean = new Array(DESCRIPTOR_LEN).fill(0);
    for (const f of frames) for (let i = 0; i < DESCRIPTOR_LEN; i++) mean[i] += f[i] / frames.length;
    const raw = mean.map((m, i) => {
      let v = 0;
      for (const f of frames) v += (f[i] - m) ** 2;
      return 1 / (v / frames.length + W_FLOOR);
    });
    const norm1 = (w: number[]) => {
      const avg = w.reduce((a, b) => a + b, 0) / w.length;
      return w.map((x) => x / avg);
    };
    weights = norm1(norm1(raw).map((x) => Math.min(W_MAX, Math.max(W_MIN, x)))).map((x) => Math.round(x * 1000) / 1000);
  }
  const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => descriptorDistance(a, b, weights);

  // dispersión: vecino más cercano de cada muestra (sin contarse a sí misma)
  const nn = frames.map((f, i) => {
    let best = Infinity;
    for (let j = 0; j < frames.length; j++) if (j !== i) best = Math.min(best, dist(f, frames[j]));
    return best;
  });
  let threshold = median(nn) * THR_SPREAD;

  // entre zonas: qué tan lejos queda cada zona del resto (lo que mide un ángulo no grabado)
  if (zones.length >= 2) {
    const perZoneCross = zones.map((z) => {
      const own: number[] = [];
      frames.forEach((f, i) => {
        if (views[i] !== z) return;
        let best = Infinity;
        frames.forEach((g, j) => {
          if (views[j] !== z) best = Math.min(best, dist(f, g));
        });
        own.push(best);
      });
      return median(own);
    });
    threshold = Math.max(threshold, median(perZoneCross) * THR_CROSS);
  }
  threshold = Math.min(THR_MAX, Math.max(THR_MIN, threshold));

  // conflictos: lecturas de las reglas frecuentes en lo grabado (en total o en alguna zona)
  const conflicts = new Set(opts.keepConflicts ?? []);
  const count = (list: readonly PoseSample[]) => {
    const m = new Map<string, number>();
    for (const x of list) if (x.label !== "other") m.set(x.label, (m.get(x.label) ?? 0) + 1);
    return m;
  };
  for (const [l, c] of count(samples)) if (c >= samples.length * CONFLICT_SHARE) conflicts.add(l);
  for (const z of zones) {
    const list = byZone.get(z)!;
    for (const [l, c] of count(list)) if (c >= list.length / 2) conflicts.add(l);
  }
  const conflictList = [...conflicts].sort();

  // negativos: las posturas de uso normal que pasarían el filtro de reglas quedan afuera
  let nearNegatives = false;
  const tmp: PoseTemplate = { frames, threshold, conflicts: conflictList, views, weights };
  const negs = (opts.negatives ?? []).filter((n) => wantsGate(n.label, conflictList));
  if (negs.length >= 10) {
    const ds = negs.map((n) => templateDistance(tmp, n.d)).sort((a, b) => a - b);
    // el 10 % más cercano: alguna vez se pudo haber hecho el gesto sin querer mientras se grababa
    const cap = ds[Math.floor(ds.length * 0.1)] * NEG_MARGIN;
    if (cap < threshold) {
      threshold = Math.max(THR_NEG_MIN, cap);
      nearNegatives = cap < THR_NEG_MIN;
    }
  }
  return {
    template: { ...tmp, threshold: Math.round(threshold * 1000) / 1000 },
    nearNegatives,
    zones: zones.length,
  };
}

/** De una plantilla guardada, las muestras por zona (para mejorarla agregando zonas). */
export function templateSamples(t: PoseTemplate): PoseSample[] {
  return t.frames.map((f, i) => ({ d: f, zone: t.views?.[i] ?? 0, label: "other" }));
}

/** Diagnóstico de un gesto frente a la mano: qué tan cerca (1 = justo en el umbral) y si lo bloquean las reglas. */
export interface GestureCheck {
  /** distancia / umbral: menos de 1 lo reconoce */
  score: number;
  /** las reglas leen la mano como otro gesto del motor y este gesto no se grabó así */
  blocked: boolean;
}

export function checkGesture(g: CustomGesture, d: ArrayLike<number>, ruleLabel: string): GestureCheck {
  return {
    score: templateDistance(g.template, d) / g.template.threshold,
    blocked: !wantsGate(ruleLabel, g.template.conflicts),
  };
}

/** Cuál gesto propio se parece a la mano (el más cercano bajo su umbral), o −1. */
export function matchGesture(gestures: readonly CustomGesture[], d: ArrayLike<number>, ruleLabel: string): number {
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < gestures.length; i++) {
    const g = gestures[i];
    if (!g.enabled) continue;
    // una postura que las reglas leen como gesto del motor solo vale si se grabó así
    if (!wantsGate(ruleLabel, g.template.conflicts)) continue;
    const score = templateDistance(g.template, d) / g.template.threshold;
    if (score < 1 && score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export interface CustomPoseResult {
  /** gesto que se disparó en este cuadro (índice), o −1 */
  fired: number;
  /** gesto que se está sosteniendo (índice), o −1 */
  holding: number;
  /** avance del sostén (0..1) */
  progress: number;
}

/** Sostén, quietud y «hay que soltar» para los gestos propios. */
export class CustomPoseTracker {
  private current = -1;
  private since = 0;
  private lastSeen = -Infinity;
  /** gesto recién disparado: no vuelve a contar hasta que se deje de ver un momento */
  private needRelease = -1;
  private releaseSeen = -Infinity;
  private cooldownUntil = -Infinity;
  private lastPalm: { x: number; y: number; t: number } | null = null;

  /**
   * `match`: el gesto que se parece en este cuadro (−1 si ninguno o no hay mano);
   * `palm`: centro de la palma (imagen) y su largo, para medir la quietud.
   */
  update(match: number, palm: { x: number; y: number; size: number } | null, t: number): CustomPoseResult {
    let still = true;
    if (palm && this.lastPalm) {
      const dt = Math.max((t - this.lastPalm.t) / 1000, 1e-3);
      const v = Math.hypot(palm.x - this.lastPalm.x, palm.y - this.lastPalm.y) / Math.max(palm.size, 1e-3) / dt;
      still = v < STILL_PALMS_PER_S;
    }
    this.lastPalm = palm ? { x: palm.x, y: palm.y, t } : null;

    if (match >= 0 && match === this.needRelease) this.releaseSeen = t;
    else if (t - this.releaseSeen > GAP_MS) this.needRelease = -1;

    if (match < 0) {
      if (t - this.lastSeen > GAP_MS) this.current = -1;
      return { fired: -1, holding: this.current, progress: this.progress(t) };
    }
    this.lastSeen = t;
    if (!still || match === this.needRelease || t < this.cooldownUntil) {
      this.current = -1;
      return { fired: -1, holding: -1, progress: 0 };
    }
    if (match !== this.current) {
      this.current = match;
      this.since = t;
    }
    if (t - this.since >= HOLD_MS) {
      this.current = -1;
      this.needRelease = match;
      this.releaseSeen = t;
      this.cooldownUntil = t + COOLDOWN_MS;
      return { fired: match, holding: -1, progress: 1 };
    }
    return { fired: -1, holding: match, progress: this.progress(t) };
  }

  private progress(t: number): number {
    return this.current < 0 ? 0 : Math.min((t - this.since) / HOLD_MS, 1);
  }

  reset(): void {
    this.current = -1;
    this.needRelease = -1;
    this.lastPalm = null;
    this.lastSeen = -Infinity;
  }
}
