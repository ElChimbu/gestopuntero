import type { Handedness, Vec3 } from "./types";

/**
 * Gestos propios: posturas de la mano que el usuario graba (unos segundos) y asocia a un atajo de
 * teclado. Se reconocen comparando con las muestras grabadas (vecino más cercano), sin entrenar
 * nada: el «descriptor» es la forma de la mano en el marco de la palma, así no importa dónde está
 * la mano, a qué distancia ni cuánto está girada; y la izquierda se espeja para valer con las dos.
 *
 * Para que no salte mientras se usa la mano normalmente, la postura tiene que sostenerse quieta
 * HOLD_MS, y una postura que las reglas leen como un gesto del motor (apuntar, pinza, puño…) solo
 * cuenta si la plantilla misma se grabó en esa postura.
 */

/** puntos que entran al descriptor (todos menos la muñeca, que es el origen) */
const N = 20;
export const DESCRIPTOR_LEN = N * 3;
/** muestras que se guardan por gesto (se submuestrea lo grabado) */
export const MAX_TEMPLATE_FRAMES = 30;
/** tiempo que hay que sostener la postura */
export const HOLD_MS = 600;
/** cuadros perdidos tolerados mientras se sostiene */
export const GAP_MS = 200;
/** después de disparar, la misma postura no vuelve a contar hasta soltarla; y nada cuenta por este tiempo */
export const COOLDOWN_MS = 1200;
/** la palma tiene que estar casi quieta (palmas por segundo) */
export const STILL_PALMS_PER_S = 0.9;
/** umbral de parecido: piso, techo y cuántas veces la dispersión de lo grabado */
const THR_MIN = 0.35;
const THR_MAX = 1.2;
const THR_SPREAD = 2.5;

/** Postura grabada. `conflict`: con qué gesto del motor la confunden las reglas (o null). */
export interface PoseTemplate {
  frames: number[][];
  threshold: number;
  conflict: string | null;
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

export function descriptorDistance(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let s = 0;
  for (let i = 0; i < DESCRIPTOR_LEN; i++) {
    const d = a[i] - b[i];
    s += d * d;
  }
  return Math.sqrt(s);
}

/** Distancia al vecino más cercano de la plantilla. */
export function templateDistance(t: PoseTemplate, d: ArrayLike<number>): number {
  let best = Infinity;
  for (const f of t.frames) {
    const v = descriptorDistance(f, d);
    if (v < best) best = v;
  }
  return best;
}

/**
 * Arma la plantilla con lo grabado: submuestrea a MAX_TEMPLATE_FRAMES y fija el umbral según qué
 * tan parecidos son los cuadros entre sí (una postura grabada temblando acepta más variación).
 * `ruleLabels`: cómo leyeron las reglas cada cuadro; si la mayoría es un gesto del motor, queda
 * como conflicto. Null si hay muy pocos cuadros.
 */
export function buildTemplate(descs: Float32Array[], ruleLabels: string[], minFrames = 10): PoseTemplate | null {
  if (descs.length < minFrames) return null;
  const n = Math.min(MAX_TEMPLATE_FRAMES, descs.length);
  const frames: number[][] = [];
  for (let k = 0; k < n; k++) {
    frames.push(Array.from(descs[Math.floor((k * descs.length) / n)], (v) => Math.round(v * 1000) / 1000));
  }
  // dispersión: distancia de cada cuadro a su vecino más cercano (sin contarse a sí mismo)
  const nn: number[] = frames.map((f, i) => {
    let best = Infinity;
    frames.forEach((g, j) => {
      if (i !== j) best = Math.min(best, descriptorDistance(f, g));
    });
    return best;
  });
  nn.sort((a, b) => a - b);
  const med = nn.length ? nn[Math.floor(nn.length / 2)] : 0;
  const threshold = Math.min(THR_MAX, Math.max(THR_MIN, med * THR_SPREAD));

  const counts = new Map<string, number>();
  for (const l of ruleLabels) counts.set(l, (counts.get(l) ?? 0) + 1);
  let conflict: string | null = null;
  let top = 0;
  for (const [l, c] of counts) {
    if (l !== "other" && c > top) {
      top = c;
      conflict = l;
    }
  }
  if (top < ruleLabels.length / 2) conflict = null;
  return { frames, threshold, conflict };
}

/** Cuál gesto propio se parece a la mano (el más cercano bajo su umbral), o −1. */
export function matchGesture(gestures: readonly CustomGesture[], d: ArrayLike<number>, ruleLabel: string): number {
  let best = -1;
  let bestScore = Infinity;
  for (let i = 0; i < gestures.length; i++) {
    const g = gestures[i];
    if (!g.enabled) continue;
    // una postura que las reglas leen como gesto del motor solo vale si se grabó así
    if (ruleLabel !== "other" && ruleLabel !== "open" && ruleLabel !== g.template.conflict) continue;
    const dist = templateDistance(g.template, d);
    const score = dist / g.template.threshold;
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
