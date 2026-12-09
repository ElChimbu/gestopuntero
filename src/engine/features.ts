import { CalibrationRect, Handedness, HandFrame, LM, Vec2, Vec3 } from "./types";

/** Características geométricas de una mano usadas por los motores de gestos. */
export interface HandFeatures {
  /** punto de apuntado en imagen espejada (0..1): nudillo + tipWeight · vector del índice */
  pointer: Vec2;
  /** nudillo del índice en imagen espejada */
  indexMcp: Vec2;
  /** vector nudillo → punta del índice en imagen espejada */
  indexVec: Vec2;
  /** centro de la palma en imagen espejada (0..1) */
  palmCenter: Vec2;
  /** largo de palma en unidades de alto de imagen (robusto a la inclinación) */
  palmLength: number;
  /** ancho / alto de la imagen */
  aspect: number;
  /** distancia pulgar-índice dividida por el tamaño de la palma */
  pinchRatio: number;
  /** distancia pulgar-medio dividida por el tamaño de la palma */
  middlePinchRatio: number;
  /** distancia pulgar-anular dividida por el tamaño de la palma */
  ringPinchRatio: number;
  /**
   * gatillo de pistola: distancia de la punta del pulgar al costado del índice (segmento
   * nudillo → primera articulación) / palma. Alta con el pulgar levantado, baja al bajarlo.
   */
  triggerRatio: number;
  /** flexión de cada dedo: 0 = estirado, 1 = cerrado del todo (ángulos 3D de las articulaciones) */
  curl: { index: number; middle: number; ring: number; pinky: number };
  /** distancia punta → nudillo del índice / tamaño de palma (baja en un puño) */
  indexReach: number;
  /**
   * distancia del punto de pinza (entre las puntas de pulgar e índice) al nudillo del medio,
   * en tamaños de palma: una pinza real ocurre delante de la palma; un puño, dentro de ella.
   */
  pinchReach: number;
  thumbExtended: boolean;
  indexExtended: boolean;
  middleExtended: boolean;
  ringExtended: boolean;
  pinkyExtended: boolean;
  /** cuatro dedos cerrados: gesto de agarrar para el scroll */
  fist: boolean;
  /** mano abierta (al menos tres dedos extendidos) */
  open: boolean;
  /** pulgar e índice en "L" con los otros dedos cerrados (gesto de marco) */
  lPose: boolean;
  /** índice y medio extendidos, anular y meñique cerrados («V» o dos dedos): gesto de deslizar */
  vPose: boolean;
  /** «llamame» 🤙: pulgar y meñique estirados, índice, medio y anular cerrados (cambiar de ventana) */
  callPose: boolean;
  /** meñique estirado e índice, medio y anular cerrados, con el pulgar afuera o adentro */
  pinkyPose: boolean;
  /** «garra»: los cuatro dedos curvados a medias y separados del pulgar, como agarrando una perilla */
  clawPose: boolean;
  /** apuntando con el pulgar apoyado sobre el medio o el anular doblados: no es un toque */
  thumbResting: boolean;
  /**
   * giro de la mano en la imagen espejada (radianes): ángulo de la línea muñeca → nudillo del
   * medio respecto de la vertical. Positivo = horario, como lo ve el usuario.
   */
  handRoll: number;
  /** dirección del índice en la imagen espejada (unitaria, corrige el aspecto) */
  indexDir: Vec2;
  /** dirección del pulgar en la imagen espejada (unitaria) */
  thumbDir: Vec2;
  handedness: Handedness | null;
}

// Medidos con manos reales (Documentos\GestoPuntero\muestras): un índice que apunta da 0,28–0,42 de
// flexión con la imagen; una pinza, 0,48 o más.
const EXTENDED_CURL = 0.4;
const CURLED_CURL = 0.55;
/** en un puño el pulgar queda cerca del índice (manos reales: ≤ 0,4; en la garra, ≥ 0,9) */
const FIST_THUMB = 0.7;
/** con todos los dedos así de cerrados es puño aunque el pulgar quede afuera */
const FIST_FULL_CURL = 0.85;
/**
 * El pulgar llega peor a la punta del medio y del anular que a la del índice: con manos reales el
 * toque queda en 0,3–0,6 palmas (la pinza, en 0,27–0,35). Estas relaciones se llevan a la escala de
 * la pinza para compararlas con el mismo umbral.
 */
export const MIDDLE_TAP_SCALE = 0.72;
export const RING_TAP_SCALE = 0.6;

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function len(v: Vec3): number {
  return Math.hypot(v.x, v.y, v.z);
}

/** Distancia del punto p al segmento a–b. */
function segmentDist(p: Vec3, a: Vec3, b: Vec3): number {
  const ab = sub(b, a);
  const ap = sub(p, a);
  const l2 = ab.x * ab.x + ab.y * ab.y + ab.z * ab.z;
  const k = l2 > 1e-12 ? Math.min(Math.max((ap.x * ab.x + ap.y * ab.y + ap.z * ab.z) / l2, 0), 1) : 0;
  return Math.hypot(ap.x - ab.x * k, ap.y - ab.y * k, ap.z - ab.z * k);
}

/** Ángulo de flexión en la articulación b (0 = recta). */
function bend(a: Vec3, b: Vec3, c: Vec3): number {
  const u = sub(a, b);
  const v = sub(c, b);
  const cos = (u.x * v.x + u.y * v.y + u.z * v.z) / Math.max(len(u) * len(v), 1e-9);
  return Math.PI - Math.acos(Math.min(Math.max(cos, -1), 1));
}

function unit2(v: Vec2): Vec2 {
  const l = Math.hypot(v.x, v.y);
  return l > 1e-9 ? { x: v.x / l, y: v.y / l } : { x: 0, y: -1 };
}

export function angleBetween(a: Vec2, b: Vec2): number {
  const cos = (a.x * b.x + a.y * b.y) / Math.max(Math.hypot(a.x, a.y) * Math.hypot(b.x, b.y), 1e-9);
  return Math.acos(Math.min(Math.max(cos, -1), 1));
}

export function computeFeatures(frame: HandFrame, tipWeight: number): HandFeatures | null {
  const lm = frame.landmarks;
  if (!lm || lm.length < 21) return null;
  const aspect = frame.aspect > 0 ? frame.aspect : 4 / 3;
  // Geometría con los puntos de la imagen (y su profundidad relativa), corrigiendo el aspecto. Los
  // puntos 3D en metros («world») parecían mejores en teoría, pero con cámaras reales deforman los
  // dedos: un índice que apunta con los otros cerrados lo dan medio doblado y alejan el pulgar del
  // dedo que toca. Con cuatro sesiones grabadas, la imagen acierta mucho más (ver README).
  const P: Vec3[] = lm.map((p) => ({ x: p.x * aspect, y: p.y, z: p.z * aspect }));
  const d3 = (a: number, b: number) => len(sub(P[a], P[b]));

  // Tamaño de palma robusto: promedia ancho y largo, así una mano de perfil o inclinada
  // no cambia tanto la escala de las distancias de pinza.
  const palmScale = Math.max(0.5 * (d3(LM.INDEX_MCP, LM.PINKY_MCP) + 0.72 * d3(LM.WRIST, LM.MIDDLE_MCP)), 1e-6);

  const mirror = (p: Vec3): Vec2 => ({ x: 1 - p.x, y: p.y });
  const dir2 = (from: number, to: number): Vec2 =>
    unit2({ x: -(lm[to].x - lm[from].x) * aspect, y: lm[to].y - lm[from].y });

  const mcp = lm[LM.INDEX_MCP];
  const tip = lm[LM.INDEX_TIP];
  const w = Math.min(Math.max(tipWeight, 0), 1);
  const indexMcp = mirror(mcp);
  const indexVec = { x: -(tip.x - mcp.x), y: tip.y - mcp.y };
  const pointer = { x: indexMcp.x + indexVec.x * w, y: indexMcp.y + indexVec.y * w };

  const palmIdx = [LM.WRIST, LM.INDEX_MCP, LM.MIDDLE_MCP, LM.RING_MCP, LM.PINKY_MCP];
  let cx = 0;
  let cy = 0;
  for (const i of palmIdx) {
    cx += lm[i].x;
    cy += lm[i].y;
  }
  const palmCenter = mirror({ x: cx / palmIdx.length, y: cy / palmIdx.length, z: 0 });
  const d2 = (a: number, b: number) => Math.hypot((lm[a].x - lm[b].x) * aspect, lm[a].y - lm[b].y);
  const palmLength = Math.max(d2(LM.WRIST, LM.MIDDLE_MCP), 1.25 * d2(LM.INDEX_MCP, LM.PINKY_MCP), 1e-4);

  const curlOf = (m: number, p: number, dd: number, t: number) => {
    const total = 0.6 * bend(P[LM.WRIST], P[m], P[p]) + bend(P[m], P[p], P[dd]) + 0.6 * bend(P[p], P[dd], P[t]);
    return Math.min(Math.max(total / 3.2, 0), 1);
  };
  const curl = {
    index: curlOf(LM.INDEX_MCP, LM.INDEX_PIP, LM.INDEX_DIP, LM.INDEX_TIP),
    middle: curlOf(LM.MIDDLE_MCP, LM.MIDDLE_PIP, LM.MIDDLE_DIP, LM.MIDDLE_TIP),
    ring: curlOf(LM.RING_MCP, LM.RING_PIP, LM.RING_DIP, LM.RING_TIP),
    pinky: curlOf(LM.PINKY_MCP, LM.PINKY_PIP, LM.PINKY_DIP, LM.PINKY_TIP),
  };
  const indexReach = d3(LM.INDEX_TIP, LM.INDEX_MCP) / palmScale;
  const pinchPoint: Vec3 = {
    x: (P[LM.THUMB_TIP].x + P[LM.INDEX_TIP].x) / 2,
    y: (P[LM.THUMB_TIP].y + P[LM.INDEX_TIP].y) / 2,
    z: (P[LM.THUMB_TIP].z + P[LM.INDEX_TIP].z) / 2,
  };
  const pinchReach = len(sub(pinchPoint, P[LM.MIDDLE_MCP])) / palmScale;

  const thumbStraight = bend(P[LM.THUMB_MCP], P[LM.THUMB_IP], P[LM.THUMB_TIP]) < (60 * Math.PI) / 180;
  const thumbReach = d3(LM.THUMB_TIP, LM.INDEX_MCP) / palmScale;
  const thumbExtended = thumbStraight && thumbReach > 0.85;

  const indexExtended = curl.index < EXTENDED_CURL;
  const middleExtended = curl.middle < EXTENDED_CURL;
  const ringExtended = curl.ring < EXTENDED_CURL;
  const pinkyExtended = curl.pinky < EXTENDED_CURL;
  const others = [curl.middle, curl.ring, curl.pinky];
  // Puño: dedos cerrados y el pulgar cerrado sobre ellos. Con manos reales una garra apretada dobla
  // los dedos tanto como un puño flojo (0,6–0,8), pero deja el pulgar lejos del índice: eso no es
  // un puño, salvo con los dedos del todo cerrados (un puño con el pulgar afuera).
  const thumbToIndex = d3(LM.THUMB_TIP, LM.INDEX_TIP) / palmScale;
  const fist =
    others.every((c) => c > CURLED_CURL) &&
    curl.index > CURLED_CURL &&
    indexReach < 0.8 &&
    (thumbToIndex < FIST_THUMB || [curl.index, ...others].every((c) => c > FIST_FULL_CURL));
  const open = [indexExtended, middleExtended, ringExtended, pinkyExtended].filter(Boolean).length >= 3;

  const indexDir = dir2(LM.INDEX_MCP, LM.INDEX_TIP);
  const thumbDir = dir2(LM.THUMB_MCP, LM.THUMB_TIP);
  const lAngle = (angleBetween(indexDir, thumbDir) * 180) / Math.PI;
  // "L" tolerante: con una cámara real el índice rara vez queda del todo recto y el pulgar
  // suele abrirse menos que en una foto.
  const lPose =
    curl.index < 0.45 &&
    thumbStraight &&
    thumbReach > 0.7 &&
    others.every((c) => c > 0.4) &&
    lAngle > 35 &&
    lAngle < 145;

  // «V» / dos dedos: el pulgar puede sujetar el anular y el meñique (eso no es clic derecho).
  const vPose =
    curl.index < 0.35 &&
    curl.middle < 0.35 &&
    curl.ring > 0.4 &&
    curl.pinky > 0.5 &&
    d3(LM.THUMB_TIP, LM.MIDDLE_TIP) / palmScale > 0.6;

  // Meñique estirado con índice, medio y anular cerrados, sea cual sea el pulgar: con el selector de
  // ventanas abierto, el pulgar baja y sube («detonar») sin que se suelte la pose.
  const pinkyPose = curl.pinky < 0.4 && curl.index > 0.5 && curl.middle > 0.5 && curl.ring > 0.45;
  // «Llamame» 🤙: tolerante como la «L» (el pulgar real se abre menos que en una foto), pero con
  // el índice bien cerrado para no confundirse con la pistola ni con apuntar.
  // (con el índice y el medio bien cerrados: una garra con el meñique suelto no es 🤙)
  const callPose = pinkyPose && thumbStraight && thumbReach > 0.7 && curl.index > 0.75 && curl.middle > 0.75;

  // «Garra» (perilla): dedos a medio cerrar, con las puntas lejos de la palma (no es un puño) y el
  // pulgar enfrentado pero sin tocar el índice (no es una pinza).
  const fingers = [curl.index, curl.middle, curl.ring, curl.pinky];
  const tipsOut =
    (d3(LM.INDEX_TIP, LM.INDEX_MCP) +
      d3(LM.MIDDLE_TIP, LM.MIDDLE_MCP) +
      d3(LM.RING_TIP, LM.RING_MCP) +
      d3(LM.PINKY_TIP, LM.PINKY_MCP)) /
    (4 * palmScale);
  const pinchRatio = thumbToIndex;
  // Con manos reales una garra apretada llega a 0,8 de flexión y deja las puntas a 0,5 palmas de los
  // nudillos, casi como un puño flojo; lo que la separa es el pulgar, enfrentado y lejos (garra
  // ≥ 1,07 palmas del nudillo del índice, puño ≤ 0,51).
  const clawPose =
    fingers.every((c) => c > 0.25 && c < 0.85) && tipsOut > 0.45 && pinchRatio > 0.55 && thumbReach > 0.8;

  // Pulgar apoyado al apuntar: con el índice estirado y el medio, el anular y el meñique doblados,
  // el pulgar descansa sobre el medio o el anular y queda tan cerca de sus puntas como en un toque.
  // En un toque real el dedo que toca está a medio doblar (manos reales: medio 0,59–0,72 con el
  // anular y el meñique estirados; anular 0,58–0,67 con el medio estirado), no los tres cerrados.
  const thumbResting =
    curl.index < EXTENDED_CURL && curl.middle > 0.7 && curl.ring > 0.6 && curl.pinky > 0.6;

  const up = dir2(LM.WRIST, LM.MIDDLE_MCP);
  const handRoll = Math.atan2(up.x, -up.y);

  return {
    pointer,
    indexMcp,
    indexVec,
    palmCenter,
    palmLength,
    aspect,
    pinchRatio,
    middlePinchRatio: (d3(LM.THUMB_TIP, LM.MIDDLE_TIP) / palmScale) * MIDDLE_TAP_SCALE,
    ringPinchRatio: (d3(LM.THUMB_TIP, LM.RING_TIP) / palmScale) * RING_TAP_SCALE,
    triggerRatio: segmentDist(P[LM.THUMB_TIP], P[LM.INDEX_MCP], P[LM.INDEX_PIP]) / palmScale,
    curl,
    indexReach,
    pinchReach,
    thumbExtended,
    indexExtended,
    middleExtended,
    ringExtended,
    pinkyExtended,
    fist,
    open,
    lPose,
    vPose,
    callPose,
    pinkyPose,
    clawPose,
    thumbResting,
    handRoll,
    indexDir,
    thumbDir,
    handedness: frame.handedness ?? null,
  };
}

/** Mapea un punto de la imagen espejada al cuadrado unitario de la calibración. */
export function mapToUnit(p: Vec2, rect: CalibrationRect): Vec2 {
  const w = Math.max(rect.right - rect.left, 0.02);
  const h = Math.max(rect.bottom - rect.top, 0.02);
  return { x: (p.x - rect.left) / w, y: (p.y - rect.top) / h };
}

/** Ordena dos esquinas opuestas en un rectángulo válido. */
export function rectFromCorners(a: Vec2, b: Vec2): CalibrationRect {
  return {
    left: Math.min(a.x, b.x),
    right: Math.max(a.x, b.x),
    top: Math.min(a.y, b.y),
    bottom: Math.max(a.y, b.y),
  };
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
