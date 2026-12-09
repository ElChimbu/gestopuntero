import { Handedness, HandFrame, Vec3 } from "../types";

/**
 * Mano sintética coherente: 21 puntos "world" (metros) construidos con ángulos de articulación
 * reales y su proyección a la imagen. Permite rotar la mano (perspectiva), elegir mano izquierda
 * o derecha y simular pinzas, puño y "L".
 */
export interface SynthOptions {
  /** posición del nudillo del índice en la imagen SIN espejar (0..1) */
  x: number;
  y: number;
  /** relación pulgar-índice / palma deseada (pulgar en modo pinza) */
  pinch?: number;
  /** relación pulgar-medio / palma (activa el modo pinza con el medio) */
  middlePinch?: number;
  /** relación pulgar-anular / palma */
  ringPinch?: number;
  /**
   * gatillo de pistola: distancia de la punta del pulgar al costado del índice (entre el nudillo
   * y la primera articulación), en tamaños de palma. Con `pose: "L"` es la pistola.
   */
  trigger?: number;
  /** «call»: 🤙 pulgar y meñique estirados, el resto cerrado; «claw»: garra de perilla */
  pose?: "point" | "open" | "fist" | "L" | "call" | "claw";
  /** flexión manual de cada dedo (0..1), pisa la de la pose */
  curls?: Partial<Record<"index" | "middle" | "ring" | "pinky", number>>;
  /** rotación de la mano alrededor de la muñeca, en grados */
  yaw?: number;
  pitch?: number;
  roll?: number;
  hand?: Handedness;
  aspect?: number;
}

const SCALE = 1.7; // unidades de alto de imagen por metro
const P = (x: number, y: number, z = 0): Vec3 => ({ x, y, z });
const add = (a: Vec3, b: Vec3, k = 1): Vec3 => P(a.x + b.x * k, a.y + b.y * k, a.z + b.z * k);
const dist = (a: Vec3, b: Vec3) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const rad = (d: number) => (d * Math.PI) / 180;

export function synthHand(o: SynthOptions): HandFrame {
  const aspect = o.aspect ?? 4 / 3;
  const pose = o.pose ?? "point";
  const base = {
    point: { index: 0, middle: 0.85, ring: 0.9, pinky: 0.9 },
    open: { index: 0, middle: 0, ring: 0, pinky: 0 },
    fist: { index: 1, middle: 1, ring: 1, pinky: 1 },
    L: { index: 0, middle: 0.95, ring: 0.95, pinky: 0.95 },
    call: { index: 1, middle: 1, ring: 1, pinky: 0 },
    claw: { index: 0.45, middle: 0.45, ring: 0.45, pinky: 0.45 },
  }[pose];
  const curls = { ...base, ...o.curls };

  const w: Vec3[] = new Array(21);
  w[0] = P(0, -0.08);
  w[5] = P(0.03, 0);
  w[9] = P(0.008, 0.005);
  w[13] = P(-0.015, 0);
  w[17] = P(-0.035, -0.005);
  w[1] = P(0.03, -0.06);
  w[2] = P(0.045, -0.04);

  // Si hay pinza con el índice, el dedo se curva un poco hacia el pulgar (como en una mano real).
  const pinchCurl = o.pinch !== undefined ? Math.min(Math.max((0.9 - o.pinch) / 0.8, 0), 1) * 0.45 : 0;
  const middleCurl = o.middlePinch !== undefined ? Math.min(Math.max((0.9 - o.middlePinch) / 0.8, 0), 1) * 0.45 : 0;
  const ringCurl = o.ringPinch !== undefined ? Math.min(Math.max((0.9 - o.ringPinch) / 0.8, 0), 1) * 0.5 : 0;

  const finger = (mcpI: number, c: number, lens: [number, number, number]) => {
    const mcp = w[mcpI];
    const b = add(mcp, w[0], -1);
    const bl = Math.hypot(b.x, b.y);
    const ux = b.x / bl;
    const uy = b.y / bl;
    // flexión en el plano (dirección base, −z): MCP 70°, PIP 100°, DIP 70° con el dedo cerrado
    const angles = [70 * c, 100 * c, 70 * c];
    let theta = 0;
    let p = mcp;
    for (let s = 0; s < 3; s++) {
      theta += rad(angles[s]);
      const dir = P(ux * Math.cos(theta), uy * Math.cos(theta), -Math.sin(theta));
      p = add(p, dir, lens[s]);
      w[mcpI + 1 + s] = p;
    }
  };
  finger(5, Math.max(curls.index, pinchCurl), [0.04, 0.025, 0.02]);
  finger(9, Math.max(curls.middle, middleCurl), [0.044, 0.028, 0.021]);
  finger(13, o.ringPinch !== undefined ? ringCurl : curls.ring, [0.041, 0.026, 0.02]);
  finger(17, curls.pinky, [0.033, 0.02, 0.018]);

  const palmScale = 0.5 * (dist(w[5], w[17]) + 0.72 * dist(w[0], w[9]));

  // Pulgar
  if (o.trigger !== undefined) {
    // perpendicular al índice, en el plano de la palma, del lado del pulgar
    const ix = w[6].x - w[5].x;
    const iy = w[6].y - w[5].y;
    const il = Math.hypot(ix, iy) || 1;
    const mid = P((w[5].x + w[6].x) / 2, (w[5].y + w[6].y) / 2, (w[5].z + w[6].z) / 2);
    w[4] = add(mid, P(iy / il, -ix / il, 0), o.trigger * palmScale);
  } else if (o.middlePinch !== undefined) {
    const d = o.middlePinch * palmScale;
    w[4] = add(w[12], P(0.6, -0.8, 0), d);
  } else if (o.ringPinch !== undefined) {
    const d = o.ringPinch * palmScale;
    w[4] = add(w[16], P(0.6, -0.8, 0), d);
  } else if (pose === "L" || pose === "call") {
    w[4] = add(w[2], P(0.92, 0.39, 0), 0.06);
  } else if (pose === "fist" || (o.pinch === undefined && curls.index > 0.5)) {
    // pulgar cruzado sobre las falanges medias del índice y el medio
    const mid = P((w[6].x + w[10].x) / 2, (w[6].y + w[10].y) / 2, (w[6].z + w[10].z) / 2);
    w[4] = add(mid, P(0, -0.01, -0.012));
  } else {
    const d = (o.pinch ?? 1.2) * palmScale;
    w[4] = add(w[8], P(0.6, -0.8, 0), d);
  }
  w[3] = P((w[2].x + w[4].x) / 2, (w[2].y + w[4].y) / 2, (w[2].z + w[4].z) / 2);

  // Mano izquierda = espejo; luego rotación alrededor de la muñeca.
  let pts = w.map((p) => (o.hand === "Left" ? P(-p.x, p.y, p.z) : p));
  const [yaw, pitch, roll] = [rad(o.yaw ?? 0), rad(o.pitch ?? 0), rad(o.roll ?? 0)];
  pts = pts.map((p0) => {
    let p = add(p0, w[0], -1);
    // roll (z)
    p = P(p.x * Math.cos(roll) - p.y * Math.sin(roll), p.x * Math.sin(roll) + p.y * Math.cos(roll), p.z);
    // pitch (x)
    p = P(p.x, p.y * Math.cos(pitch) - p.z * Math.sin(pitch), p.y * Math.sin(pitch) + p.z * Math.cos(pitch));
    // yaw (y)
    p = P(p.x * Math.cos(yaw) + p.z * Math.sin(yaw), p.y, -p.x * Math.sin(yaw) + p.z * Math.cos(yaw));
    return add(p, w[0]);
  });

  const ref = pts[5];
  const lm: Vec3[] = pts.map((p) => ({
    x: o.x - ((p.x - ref.x) * SCALE) / aspect,
    y: o.y - (p.y - ref.y) * SCALE,
    z: p.z * SCALE,
  }));

  return { landmarks: lm, world: pts, aspect, handedness: o.hand ?? "Right" };
}

/**
 * La mano como la «ve» MediaPipe: de costado estima peor la profundidad y la achata, más cuanto
 * más girada está. Una mano sintética rígida no cambia de forma con el ángulo; esta sí (sirve para
 * probar el registro de gestos propios por zonas).
 */
export function synthHandSeen(o: SynthOptions): HandFrame {
  const h = synthHand(o);
  const k = 1 - 1.2 * (Math.sin(rad(o.yaw ?? 0)) ** 2 + Math.sin(rad(o.pitch ?? 0)) ** 2);
  const w0 = h.world![0];
  return { ...h, world: h.world!.map((p) => P(p.x, p.y, w0.z + (p.z - w0.z) * Math.max(k, 0.2))) };
}
