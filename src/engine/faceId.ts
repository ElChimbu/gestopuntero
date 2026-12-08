import type { Vec2 } from "./types";

/**
 * Reconocimiento del admin por la geometría de la cara (FaceLandmarker de MediaPipe, 478 puntos).
 *
 * La firma son las distancias 3D entre puntos rígidos de la cara (ojos, nariz, frente, pómulos,
 * mandíbula), divididas por la distancia entre los ojos: no depende de lo lejos que estés y casi
 * no cambia al girar un poco la cabeza. No se guarda ninguna imagen: la plantilla es la media y el
 * desvío de esos números durante el registro.
 *
 * No es seguridad: distingue entre las pocas personas de una casa u oficina, no a un parecido.
 * Solo se corre mientras alguien sostiene la «T» para reactivar, no en cada cuadro.
 */

export interface FacePoint {
  x: number;
  y: number;
  z: number;
}

/** puntos que no se mueven al hablar ni al gesticular (índices de la malla de MediaPipe) */
export const FACE_POINTS = [
  33, 133, 362, 263, // comisuras de los ojos
  6, 168, 197, // puente de la nariz
  1, 2, 98, 327, // punta, base y aletas de la nariz
  10, // frente
  234, 454, 127, 356, // pómulos y sienes
  172, 397, // ángulos de la mandíbula
] as const;
const EYE_A = 33;
const EYE_B = 263;

/** dimensiones de la firma: todos los pares de puntos rígidos */
export const SIGNATURE_DIMS = (FACE_POINTS.length * (FACE_POINTS.length - 1)) / 2;

/** muestras para registrar una cara */
export const ENROLL_SAMPLES = 30;
/** desvío mínimo por dimensión (en distancias entre los ojos): evita que una medida muy estable pese de más */
export const STD_FLOOR = 0.015;
/** parecido máximo (desvíos promedio) para aceptar al admin */
export const MATCH_MAX = 2.5;

export interface FaceTemplate {
  v: 1;
  mean: number[];
  std: number[];
  samples: number;
  savedAt: number;
}

/** Firma de una cara; null si faltan puntos o la cara está demasiado de perfil. */
export function faceSignature(points: readonly FacePoint[], aspect: number): Float32Array | null {
  if (points.length < 468) return null;
  const P = (i: number) => points[i];
  // x y z de MediaPipe están en anchos de imagen: se pasan a la misma escala que y
  const d = (i: number, j: number) =>
    Math.hypot((P(i).x - P(j).x) * aspect, P(i).y - P(j).y, (P(i).z - P(j).z) * aspect);
  const eyes = d(EYE_A, EYE_B);
  if (!(eyes > 1e-4)) return null;
  const out = new Float32Array(SIGNATURE_DIMS);
  let k = 0;
  for (let a = 0; a < FACE_POINTS.length; a++)
    for (let b = a + 1; b < FACE_POINTS.length; b++) out[k++] = d(FACE_POINTS[a], FACE_POINTS[b]) / eyes;
  return out;
}

export function buildTemplate(samples: readonly Float32Array[], now: number): FaceTemplate {
  const n = samples.length;
  const mean = new Array<number>(SIGNATURE_DIMS).fill(0);
  const std = new Array<number>(SIGNATURE_DIMS).fill(0);
  for (const s of samples) for (let i = 0; i < SIGNATURE_DIMS; i++) mean[i] += s[i] / n;
  for (const s of samples) for (let i = 0; i < SIGNATURE_DIMS; i++) std[i] += (s[i] - mean[i]) ** 2 / n;
  for (let i = 0; i < SIGNATURE_DIMS; i++) std[i] = Math.max(Math.sqrt(std[i]), STD_FLOOR);
  return { v: 1, mean, std, samples: n, savedAt: now };
}

/** ¿La plantilla guardada sirve con esta versión? */
export function validTemplate(t: unknown): t is FaceTemplate {
  const x = t as FaceTemplate | null;
  return (
    !!x &&
    x.v === 1 &&
    Array.isArray(x.mean) &&
    Array.isArray(x.std) &&
    x.mean.length === SIGNATURE_DIMS &&
    x.std.length === SIGNATURE_DIMS &&
    x.mean.every(Number.isFinite) &&
    x.std.every((v) => Number.isFinite(v) && v > 0)
  );
}

/** Parecido con la plantilla: desvío cuadrático medio (0 = idéntico, ~1 = como en el registro). */
export function faceDistance(sig: Float32Array, t: FaceTemplate): number {
  let acc = 0;
  for (let i = 0; i < SIGNATURE_DIMS; i++) acc += ((sig[i] - t.mean[i]) / t.std[i]) ** 2;
  return Math.sqrt(acc / SIGNATURE_DIMS);
}

export interface FaceBox {
  /** centro en imagen espejada (como las manos) */
  cx: number;
  cy: number;
  /** ancho de la cara (fracción de la imagen) */
  w: number;
}

export function faceBox(points: readonly FacePoint[]): FaceBox {
  // espejado como las manos: así la cara y la mano de la misma persona quedan del mismo lado
  const l = 1 - points[234].x;
  const r = 1 - points[454].x;
  return { cx: (l + r) / 2, cy: (points[10].y + points[152].y) / 2, w: Math.max(Math.abs(r - l), 1e-3) };
}

/** máximo corrimiento de costado entre la cara y la mano de la misma persona, en anchos de cara */
export const HAND_FACE_MAX = 3;

/** ¿De qué cara es esta mano? La más cercana de costado; -1 si ninguna queda razonablemente cerca. */
export function pickFaceForHand(faces: readonly FaceBox[], hand: Vec2): number {
  let best = -1;
  let bestScore = HAND_FACE_MAX;
  for (let i = 0; i < faces.length; i++) {
    const score = Math.abs(hand.x - faces[i].cx) / faces[i].w;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}

export type GateVerdict = "ok" | "no" | "pending";

/** muestras mínimas para decidir */
const MIN_VOTES = 3;
/** sin cara asociada en tantas muestras seguidas: no se acepta */
const MAX_FACELESS = 6;
/** con el reclamo completo, cuánto se espera a juntar muestras antes de rechazar */
const DECIDE_MS = 1500;

/**
 * Votación del reclamo: junta el parecido de varias muestras mientras se sostiene la palma y
 * decide con la mediana (un cuadro con la cara movida no decide nada).
 */
export class AdminVote {
  private votes: number[] = [];
  private faceless = 0;
  private fullAt: number | null = null;
  /** último parecido medido (para mostrarlo y ajustar el umbral) */
  last: number | null = null;

  reset(): void {
    this.votes = [];
    this.faceless = 0;
    this.fullAt = null;
  }

  /** distancia a la plantilla, o null si no se encontró la cara de esa mano */
  add(distance: number | null): void {
    if (distance === null) {
      this.faceless++;
      return;
    }
    this.last = distance;
    this.votes.push(distance);
  }

  verdict(progress: number, t: number): GateVerdict {
    const n = this.votes.length;
    const med = n ? [...this.votes].sort((a, b) => a - b)[Math.floor((n - 1) / 2)] : Infinity;
    if (n >= MIN_VOTES && med > MATCH_MAX) return "no";
    if (n === 0 && this.faceless >= MAX_FACELESS) return "no";
    if (progress < 1) return "pending";
    if (n >= 2 && med <= MATCH_MAX) return "ok";
    this.fullAt ??= t;
    return t - this.fullAt > DECIDE_MS ? "no" : "pending";
  }
}

/** Registro: junta firmas de una sola cara y arma la plantilla. */
export class FaceEnrollment {
  private samples: Float32Array[] = [];

  get progress(): number {
    return this.samples.length / ENROLL_SAMPLES;
  }

  /** agrega una muestra; devuelve un aviso si hay que corregir algo */
  add(faces: number, sig: Float32Array | null): string | null {
    if (faces === 0) return "No veo tu cara: mirá a la cámara";
    if (faces > 1) return "Que quede solo tu cara frente a la cámara";
    if (!sig) return "Mirá de frente a la cámara";
    if (this.samples.length < ENROLL_SAMPLES) this.samples.push(sig);
    return null;
  }

  done(now: number): FaceTemplate | null {
    return this.samples.length >= ENROLL_SAMPLES ? buildTemplate(this.samples, now) : null;
  }
}
