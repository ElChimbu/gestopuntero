// Lectura de la cara para el modo cara: expresiones (de los «blendshapes» de MediaPipe, 0..1) y
// orientación de la cabeza (de la matriz de transformación facial). Puro: sin MediaPipe ni DOM.
// Solo números: ni imagen ni puntos de la cara salen de acá.

/** Expresiones que usaría el modo cara, cada una de 0 (neutra) a 1 (al máximo). */
export interface FaceExpr {
  /** cejas levantadas (interior y exterior) */
  brows: number;
  /** boca abierta (mandíbula) */
  jawOpen: number;
  /** sonrisa (la comisura más alta de las dos) */
  smile: number;
  /** labios fruncidos, como un beso */
  pucker: number;
  /** ojo izquierdo y derecho cerrados (de la persona) */
  blinkL: number;
  blinkR: number;
}

export interface FaceReading {
  expr: FaceExpr;
  /** giro de la cabeza a los costados y arriba/abajo, en grados (null sin matriz) */
  yaw: number | null;
  pitch: number | null;
  /**
   * puntero de la cabeza (ver `facePointer`): crece hacia tu derecha y hacia abajo, como el índice
   * en la imagen espejada. null si no se pudo calcular.
   */
  pointer?: { x: number; y: number } | null;
}

export interface FacePoint3 {
  x: number;
  y: number;
  z: number;
}

/** puntas de la nariz, comisuras externas de los ojos y bordes de la cara en la malla de MediaPipe */
const NOSE = [1, 4] as const;
const EYE_R = 33;
const EYE_L = 263;
const EDGE_R = 234;
const EDGE_L = 454;
/** a cara de frente, la punta de la nariz queda unas 0,4 distancias entre ojos debajo de los ojos */
const NOSE_DROP = 0.4;

/**
 * Puntero de la cabeza: dónde queda la punta de la nariz respecto del centro de la cara, en
 * distancias entre ojos. Mover toda la cabeza de lugar no lo cambia; girarla sí (la nariz sobresale
 * y se corre hacia el lado al que mirás). x crece al girar hacia TU derecha y y al bajar la cabeza,
 * como el puntero de la mano en la imagen espejada; con la cara de frente da cerca de (0,5; 0,5).
 * `aspect` = ancho / alto de la imagen (x y z de MediaPipe vienen en anchos de imagen).
 */
export function facePointer(lm: ArrayLike<FacePoint3>, aspect: number): { x: number; y: number } | null {
  if (lm.length <= EDGE_L) return null;
  const P = (i: number) => ({ x: lm[i].x * aspect, y: lm[i].y, z: lm[i].z * aspect });
  const er = P(EYE_R);
  const el = P(EYE_L);
  const eyeDist = Math.hypot(er.x - el.x, er.y - el.y, er.z - el.z);
  if (!(eyeDist > 1e-4)) return null;
  const nose = NOSE.map(P).reduce((a, p) => ({ x: a.x + p.x / NOSE.length, y: a.y + p.y / NOSE.length }), { x: 0, y: 0 });
  const er2 = P(EDGE_R);
  const el2 = P(EDGE_L);
  const midX = (er2.x + el2.x) / 2;
  const eyesY = (er.y + el.y) / 2;
  // la imagen no está espejada: tu derecha es la izquierda de la imagen
  const x = 0.5 + (midX - nose.x) / eyeDist;
  const y = 0.5 + (nose.y - eyesY) / eyeDist - NOSE_DROP;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

export const EXPR_KEYS = ["brows", "jawOpen", "smile", "pucker", "blinkL", "blinkR"] as const satisfies readonly (keyof FaceExpr)[];

export const EXPR_LABEL: Record<keyof FaceExpr, string> = {
  brows: "Cejas arriba",
  jawOpen: "Boca abierta",
  smile: "Sonrisa",
  pucker: "Beso",
  blinkL: "Ojo izquierdo cerrado",
  blinkR: "Ojo derecho cerrado",
};

export interface Category {
  categoryName: string;
  score: number;
}

/**
 * Expresiones a partir de las categorías de MediaPipe (52 nombres fijos). Los nombres «Left/Right»
 * de MediaPipe son de la persona (no de la imagen); la imagen que recibe no está espejada.
 */
export function exprFromBlendshapes(cats: readonly Category[]): FaceExpr {
  let browInner = 0;
  let browOuterL = 0;
  let browOuterR = 0;
  let jaw = 0;
  let smileL = 0;
  let smileR = 0;
  let pucker = 0;
  let blinkL = 0;
  let blinkR = 0;
  for (const c of cats) {
    switch (c.categoryName) {
      case "browInnerUp":
        browInner = c.score;
        break;
      case "browOuterUpLeft":
        browOuterL = c.score;
        break;
      case "browOuterUpRight":
        browOuterR = c.score;
        break;
      case "jawOpen":
        jaw = c.score;
        break;
      case "mouthSmileLeft":
        smileL = c.score;
        break;
      case "mouthSmileRight":
        smileR = c.score;
        break;
      case "mouthPucker":
        pucker = c.score;
        break;
      case "eyeBlinkLeft":
        blinkL = c.score;
        break;
      case "eyeBlinkRight":
        blinkR = c.score;
        break;
    }
  }
  return {
    // el interior de las cejas sube con casi cualquier gesto de sorpresa; el exterior es más propio
    brows: clamp01(0.5 * browInner + 0.25 * (browOuterL + browOuterR)),
    jawOpen: clamp01(jaw),
    smile: clamp01(Math.max(smileL, smileR)),
    pucker: clamp01(pucker),
    blinkL: clamp01(blinkL),
    blinkR: clamp01(blinkR),
  };
}

/**
 * Giro (yaw) e inclinación (pitch) de la cabeza en grados, desde la matriz 4×4 de MediaPipe
 * (orden por columnas). R = Rz·Ry·Rx: yaw = asin(−R20), pitch = atan2(R21, R22).
 */
export function headAngles(m: ArrayLike<number> | null | undefined): { yaw: number; pitch: number } | null {
  if (!m || m.length < 11) return null;
  const r20 = m[2];
  const r21 = m[6];
  const r22 = m[10];
  if (![r20, r21, r22].every(Number.isFinite)) return null;
  const deg = 180 / Math.PI;
  return {
    yaw: Math.asin(Math.max(-1, Math.min(1, -r20))) * deg,
    pitch: Math.atan2(r21, r22) * deg,
  };
}

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0;
}
